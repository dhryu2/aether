// 파일 수정 충돌 배너 닫기 상태 관리(순수 함수).
// 같은 세션에서 닫은 충돌은 새로고침 뒤에도 유지하되, 파일이 다시 수정돼 순번(seq)이 오르거나 새 충돌이 생기면 다시 표시한다.
import type { FileConflict } from '@shared/brain'

export const DISMISSED_CONFLICTS_KEY = 'aether.dismissedFileConflicts.v1'
const MAX_DISMISSED = 200

/** 세션과 충돌 항목 하나의 현재 상태를 나타내는 식별 문자열. 참여 세션이나 마지막 수정 순번이 바뀌면 달라진다. */
export function conflictToken(sessionId: string, conflict: FileConflict): string {
  const parts = conflict.sessions
    .map((s) => `${s.id}:${s.seq}`)
    .sort()
    .join(',')
  return `${sessionId}\0${conflict.cwd}\0${conflict.path}\0${parts}`
}

/** 해당 세션의 대화 상단에 표시할(닫히지 않은) 충돌 목록. */
export function visibleFileConflicts(
  sessionId: string | undefined,
  conflicts: readonly FileConflict[],
  dismissed: readonly string[],
): FileConflict[] {
  if (!sessionId || conflicts.length === 0) return []
  const hidden = dismissed.length > 0 ? new Set(dismissed) : null
  return conflicts.filter((c) => c.sessions.some((x) => x.id === sessionId) && (!hidden || !hidden.has(conflictToken(sessionId, c))))
}

/** 현재 세션에서 보이는 충돌들을 닫힘 목록에 더한다(최신 항목 우선, 최대 200개 유지). */
export function addDismissedConflicts(
  dismissed: readonly string[],
  sessionId: string,
  conflicts: readonly FileConflict[],
): string[] {
  if (!sessionId || conflicts.length === 0) return [...dismissed]
  const adding = conflicts.map((c) => conflictToken(sessionId, c))
  const next = [...dismissed.filter((k) => !adding.includes(k)), ...adding]
  return next.length > MAX_DISMISSED ? next.slice(next.length - MAX_DISMISSED) : next
}

export function parseDismissedConflicts(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const valid = parsed.filter((x): x is string => typeof x === 'string' && x.length > 0)
    return valid.length > MAX_DISMISSED ? valid.slice(valid.length - MAX_DISMISSED) : valid
  } catch {
    return []
  }
}

export function serializeDismissedConflicts(tokens: readonly string[]): string {
  const trimmed = tokens.length > MAX_DISMISSED ? tokens.slice(tokens.length - MAX_DISMISSED) : tokens
  return JSON.stringify(trimmed)
}
