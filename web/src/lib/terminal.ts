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
      () => {
        if (mine !== epoch) return
        failing = true
        const wait = delay
        delay = Math.min(delay * 2, RETRY_MAX_MS)
        setTimer(() => mine === epoch && send(), wait)
      },
    )
  }
  const pump = () => {
    if (inflight || !pending) return
    inflight = { data: pending.slice(0, CHUNK_CHARS), claim: pendingClaim }
    pending = pending.slice(CHUNK_CHARS)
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
    // 스냅샷은 서버가 흐름 제어 몫을 이미 새로 셈하므로 쌓아 둔 양을 버린다.
    reset() {
      stop()
      sum = 0
    },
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
/** 이 탭의 클라이언트 id. 같은 탭에서 새로고침해도 유지된다. 저장소를 못 쓰면 메모리에만 둔다. */
export function newClientId(): string {
  try {
    const saved = sessionStorage.getItem(CLIENT_ID_KEY)
    if (saved) return saved
  } catch { /* 저장소 접근이 막혀도 동작한다 */ }
  memoryId ??= `c${crypto.randomUUID().replace(/-/g, '')}`
  try { sessionStorage.setItem(CLIENT_ID_KEY, memoryId) } catch { /* 위와 같다 */ }
  return memoryId
}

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
