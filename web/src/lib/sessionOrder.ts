// 세션 목록의 표시 순서 — 사이드바 렌더와 부팅 시 기본 세션 선택이 같은 기준을 쓰도록 여기 하나만 둔다.
//   (분리돼 있으면 "화면 최상단"과 "자동 선택된 세션"이 어긋난다)
import type { SessionListItem, WorkspaceRoom } from './types'

/** 정렬에 쓰는 시각. 에이전트 응답으로 순서가 뒤바뀌지 않도록 사람의 마지막 입력을 본다. 이 값을 안 주는 옛 서버면 마지막 활동을 쓴다. */
export function sortTs(s: SessionListItem): number {
  return s.lastInputAt ?? s.lastActivityAt ?? s.createdAt
}

/** 마지막 입력 DESC → 활성 세션 우선 → 세션명 ASC. 원본 배열은 건드리지 않는다. */
export function sortSessions(sessions: SessionListItem[]): SessionListItem[] {
  return [...sessions].sort((a, b) => {
    const at = sortTs(a)
    const bt = sortTs(b)
    if (bt !== at) return bt - at
    const aActive = a.status === 'active' ? 0 : 1
    const bActive = b.status === 'active' ? 0 : 1
    if (aActive !== bActive) return aActive - bActive
    return a.displayName.localeCompare(b.displayName)
  })
}

function activeStripRank(room: Pick<WorkspaceRoom, 'attention'>): number {
  if (room.attention === 'waiting') return 0
  if (room.attention === 'running' || room.attention === 'background') return 1
  return 2
}

/**
 * 사이드바 상단 「대기 · 작업 중」 활성 띠의 정렬.
 *
 * 상태 묶음(대기 → 작업 중·백그라운드 → 자동 재개 예약)은 유지하되, 같은 묶음 안에서는
 * 실시간으로 변하는 lastActivityAt을 쓰지 않아 응답이 쏟아져도 카드 순서가 뒤바뀌지 않는다.
 *   - 대기끼리: 오래 기다린 순(attentionSince ASC)
 *   - 작업 중끼리: 사람의 마지막 입력 순(lastInputAt DESC), 없으면 생성 시각(createdAt DESC)
 *   - 자동 재개 예약끼리: 재개 예정 시각 순(autoResume.at ASC)
 *   - 모든 동점: lastInputAt DESC → createdAt DESC → id ASC로 결정적 고정
 */
export function sortActiveStripRooms<R extends Pick<WorkspaceRoom, 'id' | 'sourceSessionId' | 'attention' | 'attentionSince' | 'lastInputAt' | 'autoResume'>>(
  rooms: readonly R[],
  sessions: readonly Pick<SessionListItem, 'id' | 'lastInputAt' | 'createdAt'>[],
): R[] {
  const byId = new Map(sessions.map((s) => [s.id, s]))
  const stableInputTs = (r: R) => {
    const s = r.sourceSessionId ? byId.get(r.sourceSessionId) : undefined
    return r.lastInputAt ?? s?.lastInputAt ?? 0
  }
  const createdTs = (r: R) => {
    const s = r.sourceSessionId ? byId.get(r.sourceSessionId) : undefined
    return s?.createdAt ?? 0
  }
  return rooms
    .filter((r) => r.attention === 'waiting' || r.attention === 'running' || r.attention === 'background' || Boolean(r.autoResume))
    .sort((a, b) => {
      const ra = activeStripRank(a)
      const rb = activeStripRank(b)
      if (ra !== rb) return ra - rb
      if (ra === 0) {
        const sa = a.attentionSince ?? Number.POSITIVE_INFINITY
        const sb = b.attentionSince ?? Number.POSITIVE_INFINITY
        if (sa !== sb) return sa - sb
      } else if (ra === 2) {
        const ta = a.autoResume?.at ?? Number.POSITIVE_INFINITY
        const tb = b.autoResume?.at ?? Number.POSITIVE_INFINITY
        if (ta !== tb) return ta - tb
      }
      const ia = stableInputTs(a)
      const ib = stableInputTs(b)
      if (ib !== ia) return ib - ia
      const ca = createdTs(a)
      const cb = createdTs(b)
      if (cb !== ca) return cb - ca
      return a.id.localeCompare(b.id)
    })
}
