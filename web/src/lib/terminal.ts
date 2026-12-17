// 터미널 뷰의 순수 로직 — React와 xterm을 모른다. 입력 전송 큐, 출력 흐름 제어(ack), 스트림 메시지 해석.
import type { TerminalStreamMessage, WorkspaceRoom } from '@shared/http'

const CHUNK_CHARS = 64 * 1024 // 서버가 한 요청에 받는 상한과 같다
const MAX_BUFFERED_CHARS = 1024 * 1024 // 전송이 막힌 동안 쌓아 둘 수 있는 입력의 상한
// 새 큐의 첫 순번. 서버는 같은 실행 동안 기기별 마지막 순번을 기억하므로(새로고침·창 다시 열기 뒤에도 남는다) 1부터 세면 입력이 중복으로 버려진다.
// 일부러 아주 큰 값을 보내 서버가 기대 순번을 gap으로 알려 주게 한다. gap 요청은 쓰이지 않으므로 데이터가 두 번 쓰이지 않는다.
export const FIRST_SEQ = 2 ** 31
const RETRY_MIN_MS = 250
const RETRY_MAX_MS = 5000
export const ACK_CHARS = 128 * 1024
export const ACK_MS = 250

type InputPost = (seq: number, data: string, claim: boolean) => Promise<{ ok: true } | { gap: number }>

/**
 * 입력 전송 큐. 요청은 한 번에 하나만 나가고, 기다리는 동안의 입력은 다음 요청 하나로 묶는다.
 * 실패하면 같은 순번으로 다시 보내므로 서버가 중복을 걸러 준다. 서버가 다른 순번을 기대하면(gap) 그 순번으로 바꿔 같은 내용을 다시 보낸다.
 */
export function createInputQueue(o: { post: InputPost; onDropped(): void; setTimer?: typeof setTimeout }) {
  const setTimer = o.setTimer ?? setTimeout
  let seq = FIRST_SEQ
  let pending = ''
  let pendingClaim = false
  let inflight: { data: string; claim: boolean } | null = null
  let failing = false
  let delay = RETRY_MIN_MS
  let epoch = 0 // reset() 뒤에 도착한 옛 응답을 버리는 표

  const send = () => {
    if (!inflight) return
    const mine = epoch
    const { data, claim } = inflight
    o.post(seq, data, claim).then(
      (r) => {
        if (mine !== epoch) return
        if ('gap' in r) {
          seq = r.gap
          return send()
        }
        seq += 1
        inflight = null
        failing = false
        delay = RETRY_MIN_MS
        pump()
      },
      (e) => {
        if (mine !== epoch) return
        // 서버가 거절한 요청(gap이 아닌 4xx)은 다시 보내도 같은 답이므로 이 묶음을 버리고 알린다. 408·429는 일시 실패다.
        const status = (e as { status?: number } | null)?.status
        if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429) {
          inflight = null
          delay = RETRY_MIN_MS
          o.onDropped()
          return pump()
        }
        failing = true
        const wait = delay
        delay = Math.min(delay * 2, RETRY_MAX_MS)
        setTimer(() => mine === epoch && send(), wait)
      },
    )
  }
  const pump = () => {
    if (inflight || !pending) return
    let n = Math.min(CHUNK_CHARS, pending.length)
    const last = pending.charCodeAt(n - 1)
    if (n < pending.length && n > 1 && last >= 0xd800 && last <= 0xdbff) n-- // 짝 글자 중간에서 자르지 않는다
    inflight = { data: pending.slice(0, n), claim: pendingClaim }
    pending = pending.slice(n)
    if (!pending) pendingClaim = false
    send()
  }

  return {
    push(data: string, claim: boolean) {
      if (!data) return
      if (failing && (inflight?.data.length ?? 0) + pending.length + data.length > MAX_BUFFERED_CHARS) return o.onDropped()
      pending += data
      pendingClaim ||= claim
      pump()
    },
    reset() {
      epoch++
      seq = FIRST_SEQ
      pending = ''
      pendingClaim = false
      inflight = null
      failing = false
      delay = RETRY_MIN_MS
    },
  }
}

/** 출력 확인(ack) 모으기. 쓴 글자 수가 128K를 넘거나 250ms가 지나면 지금까지 모은 양을 한 번에 보낸다. */
export function createAckCounter(o: { post(chars: number): void; setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout }) {
  const setTimer = o.setTimer ?? setTimeout
  const clearTimer = o.clearTimer ?? clearTimeout
  let sum = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  const stop = () => {
    if (timer !== null) clearTimer(timer)
    timer = null
  }
  const flush = () => {
    stop()
    if (!sum) return
    const n = sum
    sum = 0
    o.post(n)
  }
  return {
    written(chars: number) {
      sum += chars
      if (sum >= ACK_CHARS) flush()
      else if (timer === null) timer = setTimer(flush, ACK_MS)
    },
    // 새 연결에서만 쓴다. 서버는 연결마다 흐름 제어 몫을 0에서 시작하므로 이전 연결의 미확인 양은 의미가 없다.
    // 같은 연결의 스냅샷은 서버가 보낸 양에 더해 세므로 비우면 안 된다.
    reset() {
      stop()
      sum = 0
    },
  }
}

/**
 * 연결 단위 출력 확인. 서버는 연결마다 흐름 제어 몫을 0에서 시작하므로 연결이 열릴 때만 open()으로 비운다(스냅샷에서는 부르지 않는다).
 * written()의 token은 쓰기를 맡길 때 받은 값이며, 그 사이 새 연결이 열렸으면 옛 연결의 쓰기 완료는 무시한다.
 */
export function createOutputFlow(acker: { written(chars: number): void; reset(): void }) {
  let gen = 0
  return {
    open() { gen++; acker.reset() },
    token: () => gen,
    written(token: number, chars: number) { if (token === gen) acker.written(chars) },
  }
}

/** 스트림 한 줄을 해석한다. 모르는 모양이면 null. */
export function parseStreamMessage(raw: string): TerminalStreamMessage | null {
  let m: unknown
  try {
    m = JSON.parse(raw)
  } catch {
    return null
  }
  if (!m || typeof m !== 'object') return null
  const v = m as Record<string, unknown>
  const num = (x: unknown) => typeof x === 'number'
  switch (v.t) {
    case 'snapshot':
      return typeof v.data === 'string' && num(v.cols) && num(v.rows) ? (m as TerminalStreamMessage) : null
    case 'out':
      return typeof v.data === 'string' ? (m as TerminalStreamMessage) : null
    case 'size':
      return num(v.cols) && num(v.rows) ? (m as TerminalStreamMessage) : null
    case 'exit':
      return { t: 'exit' }
    default:
      return null
  }
}

const CLIENT_ID_KEY = 'aether.terminalClientId'
let memoryId: string | null = null
const makeId = () => `c${crypto.randomUUID().replace(/-/g, '')}`
/**
 * 이 탭의 클라이언트 id. 같은 탭에서 새로고침해도 유지돼 크기 주인 자리를 잇는다. 저장소를 못 쓰면 메모리에만 둔다.
 * 브라우저의 탭 복제는 저장소를 그대로 베끼므로 아래 감시가 겹침을 알아채 새 탭 쪽 id를 바꾼다.
 */
export function newClientId(): string {
  idUsed = true
  try {
    const saved = sessionStorage.getItem(CLIENT_ID_KEY)
    if (saved) return (memoryId = saved)
  } catch { /* 저장소 접근이 막혀도 동작한다 */ }
  memoryId ??= makeId()
  try { sessionStorage.setItem(CLIENT_ID_KEY, memoryId) } catch { /* 위와 같다 */ }
  return memoryId
}

// 탭 복제 감시: 열 때 자기 id를 알리고(probing), 먼저 열려 있던 탭이 같은 id라고 답하면 새 id로 바꾼다.
// id를 한 번이라도 꺼내 쓴 뒤(idUsed)에는 바꾸지 않아 진입 요청과 터미널 창이 같은 id를 쓴다.
// shortcut: 두 탭이 거의 동시에 열리면 서로 probing이라 못 잡고, 얼어 있는 탭은 답하지 못한다. 서버가 같은 id를 한 기기로 보는 불편으로 그친다.
let idUsed = false
try {
  if (typeof BroadcastChannel !== 'undefined' && typeof sessionStorage !== 'undefined') {
    const ch = new BroadcastChannel('aether.terminalClientId')
    let probing = true
    setTimeout(() => { probing = false }, 1000)
    ch.onmessage = (e: MessageEvent<{ t: 'hello' | 'taken'; id: string }>) => {
      const { t, id } = e.data ?? {}
      if (id !== memoryId) return
      if (t === 'hello' && !probing) ch.postMessage({ t: 'taken', id })
      else if (t === 'taken' && probing && !idUsed) {
        memoryId = makeId()
        try { sessionStorage.setItem(CLIENT_ID_KEY, memoryId) } catch { /* 메모리 값만 쓴다 */ }
      }
    }
    ch.postMessage({ t: 'hello', id: newClientId() })
    idUsed = false
  }
} catch { /* 저장소·채널을 못 쓰는 브라우저에서는 감시만 건너뛴다 */ }

/** 화면이 이미 아는 값으로 알 수 있는 터미널 전환 막힘 사유. 나머지 사유는 서버 거절 코드로 안다. */
export type PresenceBlock = 'archived' | 'waiting' | 'background' | 'busy' | 'handoff' | 'auto_resume'

export function presenceBlockReason(r: Pick<WorkspaceRoom, 'archivedAt' | 'attention' | 'attentionKind' | 'backgroundTasks' | 'handoffState' | 'autoResume'> | undefined): PresenceBlock | undefined {
  if (!r) return undefined
  if (r.archivedAt) return 'archived'
  if (r.attention === 'waiting' && (r.attentionKind === 'permission' || r.attentionKind === 'question' || r.attentionKind === 'plan')) return 'waiting'
  if (r.backgroundTasks?.length) return 'background'
  if (r.attention === 'running') return 'busy'
  // 넘기기가 한도를 기다리는 동안엔 자동 재개 예약이 함께 있어, 풀 수 있는 쪽(예약 취소)을 먼저 안내한다.
  if (r.autoResume && (r.autoResume.at !== undefined || !r.autoResume.gaveUp)) return 'auto_resume'
  if (r.handoffState === 'writing' || r.handoffState === 'waiting_limit') return 'handoff'
  return undefined
}

/**
 * 손가락 끌기를 줄 수로 바꾼다. xterm은 터치를 스크롤로 바꾸지 않는다.
 * 터치 식별자(id)를 추적해 두 손가락 뒤 한 손가락으로 바뀔 때 화면이 크게 뛰지 않게 한다.
 * move는 이번에 움직일 줄 수를 돌려준다. 음수면 위(지난 내용)로 간다.
 */
export function createTouchScroll(lineHeight: () => number) {
  let activeId: number | null = null
  let lastY = 0
  let rest = 0
  let moved = false
  return {
    start(y: number, id = 0) { activeId = id; lastY = y; rest = 0; moved = false },
    end() { activeId = null; rest = 0; moved = false },
    scrolling() { return moved },
    move(y: number, id = 0): number {
      if (activeId !== id) {
        activeId = id
        lastY = y
        rest = 0
        return 0
      }
      const h = Math.max(1, lineHeight())
      rest += lastY - y
      lastY = y
      if (Math.abs(rest) >= 4) moved = true
      const lines = Math.trunc(rest / h)
      rest -= lines * h
      return lines
    },
  }
}

const HANGUL = /[ᄀ-ᇿ㄰-㆏ꥠ-꥿가-힯ힰ-퟿]/
// 탐색·제어 키는 Safari 한글 입력기에서 keyCode 229로 올 때도 input 이벤트가 없으므로 xterm에 그대로 넘긴다.
const PASS_THROUGH_KEYS = new Set([
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Escape', 'Tab',
  'Home', 'End', 'PageUp', 'PageDown', 'Delete',
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
])

/**
 * Safari·iOS 한글 입력기는 조합 이벤트 없이 첫 자모를 insertText로, 조합 갱신(ㅎ → 하 → 한)을 insertReplacementText로 보낸다.
 * xterm은 갱신을 버리고 자모를 따로 보내므로, 조합 중인 글자를 여기서 붙들었다가 다음 입력이 올 때 보낸다.
 * keydown·input은 true를 돌려주면 xterm에 넘기지 않는다. 표준 조합 이벤트(Chrome 등)가 오는 동안은 xterm에 맡긴다.
 */
export function createHangulInput(send: (text: string) => void, preview: (text: string) => void) {
  let pending = ''
  let ime = false // 마지막 keydown이 입력기 처리(macOS keyCode 229, iOS keyCode 0·자모 key)였는가
  let composing = false
  const hold = (t: string) => { pending = t; preview(t) }
  const flush = () => {
    if (!pending) return
    const t = pending
    hold('')
    send(t)
  }
  // 입력기가 두 글자 이상을 한 번에 줄 때(iOS 받침 분리: '구혀') 마지막 한 글자만 조합 중이므로 앞부분은 바로 확정해 보낸다.
  const commitAndHold = (text: string) => {
    const chars = Array.from(text)
    const last = chars.pop() ?? ''
    if (last && HANGUL.test(last)) {
      if (chars.length) send(chars.join(''))
      hold(last)
    } else {
      hold('')
      send(text)
    }
  }
  return {
    flush,
    composition(on: boolean) { composing = on; if (on) flush() },
    keydown(keyCode: number, key?: string): boolean {
      if (composing) return false
      // Shift·Ctrl·Alt·Caps Lock·Command는 혼자 글자를 만들지 않고 입력기도 조합을 이어 가므로 붙든 글자를 그대로 둔다(쌍자음 Shift).
      if (keyCode === 16 || keyCode === 17 || keyCode === 18 || keyCode === 20 || keyCode === 91 || keyCode === 93) return false
      if (key && PASS_THROUGH_KEYS.has(key)) {
        ime = false
        flush()
        return false
      }
      // 조합 중 Backspace는 보내지 않고 막는다. 뒤따르는 input 이벤트가 조합 글자를 되돌리거나 지운다.
      if (keyCode === 8 || key === 'Backspace') {
        ime = !!pending
        return ime
      }
      // iOS 가상 키보드의 한글 타건은 keyCode 0(또는 key가 자모)으로 온다. macOS Safari는 229다.
      ime = keyCode === 229 || (keyCode === 0 && (!key || key === 'Unidentified' || key === 'Process' || HANGUL.test(key))) || (!!key && HANGUL.test(key))
      if (!ime) flush()
      return ime
    },
    // 입력기가 만든 keypress를 막아 xterm이 생 자모를 한 번 더 보내지 않게 한다.
    keypress(key?: string): boolean {
      if (composing) return false
      return ime || (!!key && HANGUL.test(key))
    },
    // shortcut: 갱신이 붙든 글자의 마지막 한 글자를 바꾼다고 본다(앞 글자는 확정). 한 글자 갱신이 앞 글자까지 바꾸는 입력기가 나오면 getTargetRanges로 범위를 본다.
    input(type: string, data: string | null): boolean {
      if (composing) return false
      if (type === 'insertReplacementText' && data) { commitAndHold(data); return true }
      if (type === 'insertText' && data) {
        flush()
        if (HANGUL.test(data)) { commitAndHold(data); return true }
        if (ime) { send(data); return true }
        return false
      }
      if (type === 'deleteContentBackward' && (pending || ime)) {
        if (pending) hold('')
        else send('\x7f')
        return true
      }
      if ((type === 'insertLineBreak' || type === 'insertParagraph') && ime) { flush(); send('\r'); return true }
      flush()
      return false
    },
  }
}
