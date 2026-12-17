/**
 * 터미널 입력 큐·출력 확인(ack)·세션 잠듦 판정 시험. 실행: npx tsx web/test/terminalInput.test.ts
 * 가짜 타이머와 가짜 post로 결정적으로 돈다.
 */
import { FIRST_SEQ, createAckCounter, createHangulInput, createInputQueue, createOutputFlow, newClientId, parseStreamMessage } from '../src/lib/terminal'
import { isSessionAsleep } from '../src/lib/store'
import type { SessionListItem } from '../src/lib/types'

let fail = 0
const check = (name: string, ok: boolean) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`)
  if (!ok) fail++
}
const tick = () => new Promise<void>((r) => setImmediate(r))

/** 가짜 타이머 — 만든 순서대로 시각 순서로 실행한다. */
function fakeTimers() {
  const q: { at: number; fn: () => void; id: number }[] = []
  let now = 0
  let n = 0
  return {
    setTimer: ((fn: () => void, ms: number) => { q.push({ at: now + ms, fn, id: ++n }); return n }) as unknown as typeof setTimeout,
    clearTimer: ((id: number) => { const i = q.findIndex((t) => t.id === id); if (i >= 0) q.splice(i, 1) }) as unknown as typeof clearTimeout,
    async advance(ms: number) {
      now += ms
      for (;;) {
        q.sort((a, b) => a.at - b.at)
        if (!q.length || q[0].at > now) break
        q.shift()!.fn()
        await tick()
      }
    },
    delays: () => q.map((t) => t.at - now),
  }
}

type Call = { seq: number; data: string; claim: boolean; resolve(r: { ok: true } | { gap: number }): void; reject(e?: unknown): void }
function fakePost() {
  const calls: Call[] = []
  const post = (seq: number, data: string, claim: boolean) =>
    new Promise<{ ok: true } | { gap: number }>((resolve, reject) => calls.push({ seq, data, claim, resolve, reject }))
  return { calls, post }
}

// 직렬 전송 + 묶기 + claim OR
{
  const f = fakePost()
  const q = createInputQueue({ post: f.post, onDropped: () => {} })
  q.push('a', false)
  q.push('b', true)
  q.push('c', false)
  check('요청은 한 번에 하나', f.calls.length === 1 && f.calls[0].seq === FIRST_SEQ && f.calls[0].data === 'a')
  f.calls[0].resolve({ ok: true })
  await tick()
  check('대기 중 입력은 하나로 묶고 claim은 OR', f.calls.length === 2 && f.calls[1].seq === FIRST_SEQ + 1 && f.calls[1].data === 'bc' && f.calls[1].claim === true)
}

// 64K 분할
{
  const f = fakePost()
  const q = createInputQueue({ post: f.post, onDropped: () => {} })
  q.push('x'.repeat(64 * 1024 * 2 + 5), false)
  const sizes: number[] = []
  for (let i = 0; i < 3; i++) {
    await tick()
    sizes.push(f.calls[i].data.length)
    f.calls[i].resolve({ ok: true })
  }
  check('64K씩 나눠 보낸다', sizes[0] === 65536 && sizes[1] === 65536 && sizes[2] === 5 && f.calls.map((c) => c.seq).join() === `${FIRST_SEQ},${FIRST_SEQ + 1},${FIRST_SEQ + 2}`)
}

// 재전송: 같은 seq, 250ms부터 2배, 최대 5초, 중복 없음
{
  const f = fakePost()
  const t = fakeTimers()
  const q = createInputQueue({ post: f.post, onDropped: () => {}, setTimer: t.setTimer })
  q.push('hi', false)
  q.push('!', false)
  const waits: number[] = []
  for (let i = 0; i < 8; i++) {
    f.calls[i].reject()
    await tick()
    waits.push(t.delays()[0])
    await t.advance(t.delays()[0])
  }
  check('재전송 간격 250ms부터 2배, 최대 5초', waits.join() === '250,500,1000,2000,4000,5000,5000,5000')
  check('재전송은 같은 seq·내용, 새 요청이 끼지 않는다', f.calls.length === 9 && f.calls.every((c) => c.seq === FIRST_SEQ && c.data === 'hi'))
  f.calls[8].resolve({ ok: true })
  await tick()
  check('성공 뒤 묶인 입력이 다음 seq로 나간다', f.calls[9].seq === FIRST_SEQ + 1 && f.calls[9].data === '!')
}

// gap: seq를 기대값으로 바꿔 같은 내용을 다시 보낸다
{
  const f = fakePost()
  const q = createInputQueue({ post: f.post, onDropped: () => {} })
  q.push('abc', true)
  f.calls[0].resolve({ gap: 7 })
  await tick()
  check('gap이면 seq=expected로 같은 내용을 재전송', f.calls.length === 2 && f.calls[1].seq === 7 && f.calls[1].data === 'abc' && f.calls[1].claim)
  f.calls[1].resolve({ ok: true })
  await tick()
  q.push('d', false)
  check('이후 seq는 expected 다음부터', f.calls[2].seq === 8)
}

// 서버가 기기별 마지막 순번(100)을 기억하는 상태에서 새 큐의 첫 입력은 gap을 거쳐 한 번만 쓰인다
{
  let last = 100
  const written: string[] = []
  const post = async (seq: number, data: string) => {
    if (seq <= last) return { ok: true as const } // 중복: 쓰지 않고 성공으로 답한다
    if (seq > last + 1) return { gap: last + 1 }
    last = seq
    written.push(data)
    return { ok: true as const }
  }
  const q = createInputQueue({ post, onDropped: () => {} })
  q.push('hello', true)
  for (let i = 0; i < 5; i++) await tick()
  check('서버 last가 100이어도 첫 입력이 한 번만 쓰인다', written.join() === 'hello' && last === 101)
  q.push('!', false)
  for (let i = 0; i < 5; i++) await tick()
  check('이어지는 입력도 순서대로 쓰인다', written.join() === 'hello,!' && last === 102)
}

// 1M 상한
{
  const f = fakePost()
  const t = fakeTimers()
  let dropped = 0
  const q = createInputQueue({ post: f.post, onDropped: () => dropped++, setTimer: t.setTimer })
  q.push('y'.repeat(600 * 1024), false)
  q.push('y'.repeat(300 * 1024), false)
  check('정상일 때는 상한 없이 쌓는다', dropped === 0)
  f.calls[0].reject()
  await tick()
  q.push('z'.repeat(200 * 1024), false)
  check('끊긴 동안 1M를 넘으면 새 입력을 버리고 알린다', dropped === 1)
  q.push('ok', false)
  check('상한 아래면 계속 받는다', dropped === 1)
  q.reset()
  q.push('after', false)
  check('reset 뒤 seq는 처음 값부터', f.calls[f.calls.length - 1].seq === FIRST_SEQ && f.calls[f.calls.length - 1].data === 'after')
}

// ack
{
  const t = fakeTimers()
  const posts: number[] = []
  const a = createAckCounter({ post: (n) => posts.push(n), setTimer: t.setTimer, clearTimer: t.clearTimer })
  a.written(100)
  a.written(50)
  check('250ms 전에는 보내지 않는다', posts.length === 0)
  await t.advance(250)
  check('250ms 뒤 모은 양을 한 번에', posts.join() === '150')
  a.written(100 * 1024)
  a.written(28 * 1024)
  check('128K에 닿으면 즉시', posts.join() === '150,131072')
  await t.advance(1000)
  check('즉시 보낸 뒤 남는 타이머가 없다', posts.length === 2)
  a.written(10)
  a.reset()
  await t.advance(1000)
  check('새 연결 reset은 쌓인 양과 타이머를 버린다', posts.length === 2)
}

// 연결 흐름: 같은 연결의 스냅샷(open을 부르지 않음)을 오가도 서버 몫이 0으로 돌아오고, 새 연결 뒤 옛 쓰기 완료는 무시된다
{
  const t = fakeTimers()
  let acked = 0
  const flow = createOutputFlow(createAckCounter({ post: (n) => { acked += n }, setTimer: t.setTimer, clearTimer: t.clearTimer }))
  flow.open()
  let sent = 0
  const tok = flow.token()
  for (const size of [1000, 300 * 1024, 50, 70 * 1024, 7]) { // 출력과 스냅샷을 섞어, 확인 전에 스냅샷이 끼어드는 순서로 보낸다
    sent += size
    flow.written(tok, size)
  }
  await t.advance(1000)
  check('스냅샷을 거쳐도 서버 몫이 0', sent - acked === 0)
  flow.written(tok, 500) // 아직 확인 안 보낸 양
  flow.open() // 재연결 — 서버 몫도 새로 0
  flow.written(tok, 700) // 옛 연결의 늦은 쓰기 완료
  await t.advance(1000)
  check('재연결 뒤 옛 연결의 확인은 버려진다', acked === sent)
}

// 4xx 거절은 버리고 알린다. 일시 실패(5xx·네트워크)는 계속 다시 보낸다
{
  const f = fakePost()
  const t = fakeTimers()
  let dropped = 0
  const q = createInputQueue({ post: f.post, onDropped: () => dropped++, setTimer: t.setTimer })
  q.push('a', false)
  f.calls[0].reject(Object.assign(new Error('x'), { status: 413 }))
  await tick()
  check('gap이 아닌 4xx는 묶음을 버리고 알린다', dropped === 1 && t.delays().length === 0)
  q.push('b', false)
  await tick()
  check('버린 뒤 다음 입력은 같은 순번으로 보낸다', f.calls[1].seq === FIRST_SEQ && f.calls[1].data === 'b')
  f.calls[1].reject(Object.assign(new Error('x'), { status: 503 }))
  await tick()
  check('5xx는 다시 보낸다', dropped === 1 && t.delays().length === 1)
}

// 64K 경계가 서로게이트 쌍 중간이면 한 칸 앞에서 자른다
{
  const f = fakePost()
  const q = createInputQueue({ post: f.post, onDropped: () => {} })
  q.push('x'.repeat(65535) + '😀', false) // 65536번째 글자가 쌍의 앞 절반
  const first = f.calls[0].data
  check('짝 글자를 가르지 않는다', first.length === 65535 && first.charCodeAt(first.length - 1) === 0x78)
}

// 스트림 해석, 클라이언트 id
{
  check('out 해석', JSON.stringify(parseStreamMessage('{"t":"out","data":"x"}')) === '{"t":"out","data":"x"}')
  check('snapshot 해석', parseStreamMessage('{"t":"snapshot","data":"","cols":80,"rows":24}')?.t === 'snapshot')
  check('잘못된 입력은 null', parseStreamMessage('x') === null && parseStreamMessage('{"t":"out"}') === null && parseStreamMessage('{"t":"zzz"}') === null && parseStreamMessage('null') === null)
  const id = newClientId()
  check('저장소가 없어도 id가 같은 값으로 유지되고 서버 규칙에 맞는다', id === newClientId() && /^[A-Za-z0-9_-]{8,64}$/.test(id))
}

// isSessionAsleep
{
  const item = (o: object) => ({ id: 's1', ...o }) as unknown as SessionListItem
  check('끝난 세션은 잠들었다', isSessionAsleep([item({ status: 'completed' })], 's1'))
  check('터미널이 열려 있으면 잠들지 않았다', !isSessionAsleep([item({ status: 'completed', terminal: 'running' })], 's1'))
}

// 한글 입력기(iOS keyCode 0 / macOS Safari 229)
{
  const make = () => {
    const sent: string[] = []
    const h = createHangulInput((t) => sent.push(t), () => {})
    // iOS 가상 키보드: keydown은 keyCode 0, keypress는 막혀야 하고, 이어서 input이 온다.
    const ios = (kind: string, data: string | null, key = data ?? 'Unidentified') => {
      const blocked = h.keydown(0, key)
      return blocked && h.keypress(key) && h.input(kind, data)
    }
    return { sent, h, ios }
  }

  {
    const { sent, h, ios } = make()
    const steps: [string, string][] = [
      ['insertText', 'ㄱ'], ['insertReplacementText', '구'], ['insertReplacementText', '궇'], ['insertReplacementText', '구혀'],
      ['insertReplacementText', '현'], ['insertReplacementText', '혛'], ['insertReplacementText', '현하'], ['insertReplacementText', '한'],
      ['insertText', 'ㄱ'], ['insertReplacementText', '거'],
    ]
    const all = steps.every(([k, d]) => ios(k, d))
    check('iOS: 모든 타건을 입력기 처리로 보고 xterm에 넘기지 않는다', all)
    check('iOS: 조합 중 글자를 끝까지 보내지 않는다(마지막 글자 거만 남음)', sent.join('') === '구현한')
    check('iOS: Enter 때 마지막 글자까지 정확히 "구현한거"', h.keydown(13, 'Enter') === false && sent.join('') === '구현한거')
  }
  {
    const { sent, h, ios } = make()
    ios('insertText', 'ㅎ'); ios('insertReplacementText', '하'); ios('insertReplacementText', '한'); ios('insertReplacementText', '한ㄱ')
    ios('insertReplacementText', '그'); ios('insertReplacementText', '거')
    h.keydown(13, 'Enter')
    check('iOS: 뒤 자모가 "한ㄱ" 한 덩어리로 와도 앞 글자는 확정하고 "한거"가 된다', sent.join('') === '한거')
  }
  {
    const { sent, h, ios } = make()
    ios('insertText', 'ㄱ'); ios('insertReplacementText', '구'); ios('insertReplacementText', '궇')
    check('조합 중 Backspace는 xterm으로 보내지 않고 붙든 글자를 보존한다', h.keydown(8, 'Backspace') === true && sent.length === 0)
    h.input('insertReplacementText', '구')
    h.keydown(13, 'Enter')
    check('Backspace 뒤 갱신으로 "궇"이 "구"로 되돌아간다', sent.join('') === '구')
  }
  {
    const { sent, h } = make()
    h.keydown(0, 'ㄱ'); h.input('insertText', 'ㄱ')
    check('단자모 조합 중 Backspace는 deleteContentBackward로 지워진다', h.keydown(8, 'Backspace') === true && h.input('deleteContentBackward', null) === true && sent.length === 0)
    check('붙든 글자가 없으면 Backspace는 xterm에 통과', h.keydown(8, 'Backspace') === false)
  }
  {
    const { sent, h } = make()
    h.keydown(229); h.input('insertText', 'ㅎ'); h.input('insertReplacementText', '하')
    check('macOS Safari: Shift(16)는 조합을 건드리지 않는다', h.keydown(16, 'Shift') === false && sent.length === 0)
    check('macOS Safari: 방향키·Esc는 229로 와도 조합 글자를 보내고 통과', h.keydown(229, 'ArrowLeft') === false && sent.join('') === '하' && h.keydown(229, 'Escape') === false)
    check('영문 일반 키는 막지 않는다', h.keydown(65, 'a') === false && h.keypress('a') === false)
  }
}

if (fail) {
  console.log(`\n${fail}건 실패`)
  process.exit(1)
}
console.log('\n통과')
