import assert from 'node:assert/strict'
import { advanceEntranceState, createEntranceState, entranceKindOf } from '../src/lib/messageEntrance'
import type { StreamSeg } from '../src/lib/streamSegments'

function test(name: string, fn: () => void) {
  try {
    fn()
    console.log(`PASS: ${name}`)
  } catch (err) {
    console.error(`FAIL: ${name}`)
    throw err
  }
}

const u = (seq: number, text: string, opts?: { clientMessageId?: string; optimistic?: true }): StreamSeg => ({
  kind: 'user',
  key: `u-${seq}`,
  seq,
  convo: true,
  text,
  ...opts,
})

const live = (turnSeq: number, seq: number, text: string): StreamSeg => ({
  kind: 'live',
  key: `lv-${turnSeq}`,
  seq,
  convo: true,
  text,
})

const textSeg = (turnSeq: number, seq: number, text: string): StreamSeg => ({
  kind: 'text',
  key: `lv-${turnSeq}`,
  seq,
  convo: true,
  text,
})

const resultSeg = (seq: number): StreamSeg => ({
  kind: 'result',
  key: `r-${seq}`,
  seq,
  convo: true,
  turn: { status: 'ok', durationMs: 100 },
  ts: 1,
})

test('최초 세션 열기에서는 기존 메시지가 전혀 애니메이션하지 않는다', () => {
  const segs = [u(1, '안녕'), textSeg(1, 2, '안녕하세요'), resultSeg(3)]
  const st = createEntranceState('s1', segs)
  for (const s of segs) assert.equal(entranceKindOf(st, s), 'none')
})

test('빈 세션에서 첫 전송(local_user)은 즉시 user 모션이 붙고 서버 echo에서는 더블 바운스하지 않는다', () => {
  const local = u(-1, '첫 질문', { clientMessageId: 'cid-1', optimistic: true })
  const st1 = createEntranceState('s1', [local])
  assert.equal(entranceKindOf(st1, local), 'user')

  const confirmed = u(10, '첫 질문', { clientMessageId: 'cid-1' })
  const st2 = advanceEntranceState(st1, 's1', [confirmed])
  assert.equal(entranceKindOf(st2, confirmed), 'none')
})

test('기존 대화가 있는 세션에서 전송 시 음수 local_user가 즉시 올라오고 확정 echo는 조용히 교체된다', () => {
  const init = [u(1, '이전 질문'), textSeg(1, 2, '이전 답')]
  const st0 = createEntranceState('s1', init)

  const local = u(-1, '새 질문', { clientMessageId: 'cid-2', optimistic: true })
  const st1 = advanceEntranceState(st0, 's1', [...init, local])
  assert.equal(entranceKindOf(st1, init[0]), 'none')
  assert.equal(entranceKindOf(st1, init[1]), 'none')
  assert.equal(entranceKindOf(st1, local), 'user')

  // 같은 상태로 다시 advance해도 객체 참조가 유지되고 클래스가 끊기지 않는다
  const st1Same = advanceEntranceState(st1, 's1', [...init, local])
  assert.equal(st1Same, st1)
  assert.equal(entranceKindOf(st1Same, local), 'user')

  const confirmed = u(10, '새 질문', { clientMessageId: 'cid-2' })
  const st2 = advanceEntranceState(st1, 's1', [...init, confirmed])
  assert.equal(entranceKindOf(st2, confirmed), 'none')
})

test('clientMessageId 없는 local_user도 본문 매칭으로 더블 바운스를 막고, 같은 내용 재전송은 다시 올라온다', () => {
  const init = [u(1, '안녕')]
  const st0 = createEntranceState('s1', init)

  const local = u(-1, '고마워', { optimistic: true })
  const st1 = advanceEntranceState(st0, 's1', [...init, local])
  assert.equal(entranceKindOf(st1, local), 'user')

  const confirmed = u(2, '고마워')
  const st2 = advanceEntranceState(st1, 's1', [...init, confirmed])
  assert.equal(entranceKindOf(st2, confirmed), 'none')

  // 다른 기기에서 같은 글자가 직접 도착하면 소비 후이므로 정상 등장
  const remote = u(3, '고마워')
  const st3 = advanceEntranceState(st2, 's1', [...init, confirmed, remote])
  assert.equal(entranceKindOf(st3, remote), 'user')
})

test('local_user 없이 서버에서 직접 온 사용자 메시지는 user 모션으로 올라온다', () => {
  const init = [u(1, '이전')]
  const st0 = createEntranceState('s1', init)

  const incoming = u(5, '자동 재개 또는 다른 기기')
  const st1 = advanceEntranceState(st0, 's1', [...init, incoming])
  assert.equal(entranceKindOf(st1, incoming), 'user')
})

test('봇 live 스트리밍은 bot 모션으로 올라오고, 같은 key가 text로 확정될 때는 재바운스하지 않는다', () => {
  const init = [u(1, '질문')]
  const st0 = createEntranceState('s1', init)

  const lv1 = live(1, 2, '생각 중')
  const st1 = advanceEntranceState(st0, 's1', [...init, lv1])
  assert.equal(entranceKindOf(st1, lv1), 'bot')

  // 스트리밍 토큰 성장(seq 증가, 같은 key) 중에도 클래스 유지
  const lv2 = live(1, 3, '생각 중입니다...')
  const st2 = advanceEntranceState(st1, 's1', [...init, lv2])
  assert.equal(entranceKindOf(st2, lv2), 'bot')

  // 턴 완료로 live -> text 교체: 같은 key가 이미 live로 올라왔으므로 재바운스 금지
  const done = textSeg(1, 3, '생각 중입니다...')
  const res = resultSeg(4)
  const st3 = advanceEntranceState(st2, 's1', [...init, done, res])
  assert.equal(entranceKindOf(st3, done), 'none')
  assert.equal(entranceKindOf(st3, res), 'bot')
})

test('live 없이 바로 text로 도착한 봇 응답은 bot 모션으로 부드럽게 올라온다', () => {
  const init = [u(1, '질문')]
  const st0 = createEntranceState('s1', init)

  const done = textSeg(1, 2, '바로 온 답변')
  const st1 = advanceEntranceState(st0, 's1', [...init, done])
  assert.equal(entranceKindOf(st1, done), 'bot')
})

test('초기 로드 때 이미 있던 live가 text로 굳어도 재바운스하지 않는다', () => {
  const init = [u(1, '질문'), live(1, 2, '쓰는 중')]
  const st0 = createEntranceState('s1', init)
  assert.equal(entranceKindOf(st0, init[1]), 'none')

  const done = textSeg(1, 3, '쓰는 중 완료')
  const st1 = advanceEntranceState(st0, 's1', [init[0], done])
  assert.equal(entranceKindOf(st1, done), 'none')
})

test('위로 스크롤해 과거 묶음을 앞에 붙이면(prepend) 어떤 조각도 애니메이션하지 않는다', () => {
  const init = [u(20, '최근 질문'), textSeg(20, 21, '최근 답')]
  const st0 = createEntranceState('s1', init)

  const older = [u(5, '옛 질문'), textSeg(5, 6, '옛 답')]
  const st1 = advanceEntranceState(st0, 's1', [...older, ...init])
  for (const s of [...older, ...init]) assert.equal(entranceKindOf(st1, s), 'none')
})

test('다른 세션으로 전환하면 새 세션의 기존 메시지는 조용히 표시된다', () => {
  const s1 = [u(1, '세션1')]
  const st1 = createEntranceState('s1', s1)
  const s2 = [u(10, '세션2 질문'), textSeg(10, 11, '세션2 답')]
  const st2 = advanceEntranceState(st1, 's2', s2)
  assert.equal(st2.sessionId, 's2')
  for (const s of s2) assert.equal(entranceKindOf(st2, s), 'none')
})
