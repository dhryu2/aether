// 자동 재개 예약의 시각 표시와 입력 변환. React도 저장소도 모른다.

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

/** 시각만 보여 준다("3:00"). 오늘이 아니면 날짜를 앞에 붙인다("11/3 3:00"). 분은 항상 두 자리다. */
export function autoResumeTimeText(at: number, now = Date.now()): string {
  const d = new Date(at)
  const time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
  return sameDay(d, new Date(now)) ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`
}

/** 시각 값("HH:MM")에 해당하는 다음 시각(ms). 이미 지났거나 같으면 다음 날이다. 모양이 틀리면 null. */
export function nextOccurrence(hhmm: string, now = Date.now()): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) return null
  const d = new Date(now)
  d.setHours(h, min, 0, 0)
  if (d.getTime() <= now) d.setDate(d.getDate() + 1)
  return d.getTime()
}

/** 시각이 오늘인지 내일인지. 그보다 뒤면 날짜("11/5")를 준다. */
export function autoResumeDay(at: number, now = Date.now()): string {
  const d = new Date(at)
  const next = new Date(now)
  if (sameDay(d, next)) return 'today'
  next.setDate(next.getDate() + 1)
  return sameDay(d, next) ? 'tomorrow' : `${d.getMonth() + 1}/${d.getDate()}`
}

/** "HH:MM"을 오전/오후, 12시간제 시, 분으로 나눈다. 0시는 오전 12시, 12시는 오후 12시다. */
export function splitTime(hhmm: string): { pm: boolean; hour: number; minute: number } {
  const [h, minute] = hhmm.split(':').map(Number)
  return { pm: h >= 12, hour: h % 12 || 12, minute }
}

/** splitTime의 반대. */
export function joinTime({ pm, hour, minute }: { pm: boolean; hour: number; minute: number }): string {
  return `${String((hour % 12) + (pm ? 12 : 0)).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/** 이어 친 숫자에 한 자리를 더한다. 최댓값을 넘거나 두 자리가 차 있으면 새 숫자로 시작한다. */
export function typeDigit(typed: string, digit: string, max: number): string {
  const next = typed + digit
  return next.length <= 2 && Number(next) <= max ? next : digit
}

/** 시각 입력 칸의 초기값("HH:MM", 두 자리). */
export function timeInputValue(at: number): string {
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * 예약 전송을 처음 열 때 채울 시각("HH:MM").
 * 100%에 도달한 한도 창의 초기화 시각이 미래에 있으면 그 시각에 1분을 더한 값을 쓰고,
 * 아니면 지금부터 30분 뒤를 5분 단위로 올린 값을 돌려준다.
 */
export function defaultScheduleTime(
  windows: readonly { utilization?: number | null; resetsAt?: string | null }[] | undefined,
  now = Date.now(),
): string {
  let latestReset = 0
  if (windows) {
    for (const w of windows) {
      if (typeof w.utilization !== 'number' || w.utilization < 100 || !w.resetsAt) continue
      const ms = Date.parse(w.resetsAt)
      if (Number.isFinite(ms) && ms > now && ms > latestReset) latestReset = ms
    }
  }
  if (latestReset > 0) return timeInputValue(latestReset + 60_000)
  const step = 300_000
  return timeInputValue(Math.ceil((now + 30 * 60_000) / step) * step)
}
