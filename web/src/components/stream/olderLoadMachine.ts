// 이전 기록 불러오기의 상태 전이 — 순수 함수만 둔다(React·DOM을 모른다).
//
// 이전에는 "서버 응답 대기 중인가", "앵커 보정 중인가", "이 지점은 실패했는가"를 ref 여러 개로 따로 들고 있어서
// 불러오는 경로(스크롤·상단 센티널·빈 대화 탐색)마다 규칙이 조금씩 달랐다. 상태를 여기 하나로 모은다.
//
//   idle ──fetch──▶ fetching ──fetched(changed, anchored)──▶ settling ──settled──▶ idle
//     │                 └──fetched(실패 또는 앵커 없음)──────────────────────────▶ idle (실패면 failedAt 기록)
//     └──expand──▶ settling   (서버가 아니라 이미 받은 데이터로 렌더 창만 넓힐 때)
//
// settling은 prepend가 화면에 반영된 뒤 위치를 맞추는 동안이다. 이 동안에는 새 불러오기를 시작하지 않는다.

import type { OlderSearchPaging } from './olderHistorySearch'

export type OlderLoadState = {
  phase: 'idle' | 'fetching' | 'settling'
  cursor: number | null // fetching일 때 요청한 지점(그 시점의 oldestSeq)
  failedAt: number | null // 실패·빈 페이지로 끝난 지점 — 같은 지점을 자동으로 다시 시도하지 않는다
  /**
   * 보류 중인 앵커가 기다리는 기준 prependRev.
   * - number: fetchOlder로 잡은 앵커 → store.older[id].prependRev가 이 값보다 커졌을 때만 소비한다.
   * - null: 로컬 창 확장(expand)으로 잡은 앵커(또는 대기 없음) → 서버 olderLoading과 무관하게 소비한다.
   */
  anchorAfterRev: number | null
}

export const OLDER_IDLE: OlderLoadState = { phase: 'idle', cursor: null, failedAt: null, anchorAfterRev: null }

export type OlderLoadEvent =
  | { type: 'reset' }
  | { type: 'fetch'; cursor: number; prependRev?: number }
  | { type: 'expand' }
  | { type: 'fetched'; cursor: number; changed: boolean; anchored: boolean }
  | { type: 'settled' }

export function olderLoadNext(s: OlderLoadState, e: OlderLoadEvent): OlderLoadState {
  switch (e.type) {
    case 'reset':
      return OLDER_IDLE
    case 'fetch':
      return s.phase === 'idle'
        ? { phase: 'fetching', cursor: e.cursor, failedAt: null, anchorAfterRev: e.prependRev ?? 0 }
        : s
    case 'expand':
      return s.phase === 'idle' ? { ...s, phase: 'settling', anchorAfterRev: null } : s
    case 'fetched':
      // 늦게 끝난 옛 요청(다른 지점·이미 리셋)은 지금 상태를 건드리지 않는다.
      if (s.phase !== 'fetching' || s.cursor !== e.cursor) return s
      if (!e.changed) return { phase: 'idle', cursor: null, failedAt: e.cursor, anchorAfterRev: null }
      return { phase: e.anchored ? 'settling' : 'idle', cursor: null, failedAt: null, anchorAfterRev: e.anchored ? s.anchorAfterRev : null }
    case 'settled':
      return s.phase === 'settling' ? { ...s, phase: 'idle', anchorAfterRev: null } : s
  }
}

/** 지금 로컬 렌더 창을 넓혀도 되는가 — 진행 중인 서버 과거 로드(olderLoading)와 겹치지 않는다. */
export function canExpandWindow(s: OlderLoadState, older: OlderSearchPaging): boolean {
  return s.phase === 'idle' && !older?.loading
}

/** 지금 서버에서 한 페이지 더 받아도 되는가. `auto`(센티널·탐색)는 실패한 지점을 다시 시도하지 않는다. */
export function canFetchOlder(s: OlderLoadState, older: OlderSearchPaging, auto: boolean): boolean {
  if (s.phase !== 'idle' || !older?.hasOlder || older.loading) return false
  return !(auto && s.failedAt === older.oldestSeq)
}

/** 자동 불러오기가 현재 경계에서 실패해 멈춘 상태인가 — 무한 스피너 대신 재시도 버튼을 보일지 판정한다. */
export function isOlderStalled(s: OlderLoadState, older: OlderSearchPaging): boolean {
  if (s.phase !== 'idle' || !older?.hasOlder || older.loading) return false
  return s.failedAt != null && s.failedAt === older.oldestSeq
}

/**
 * 지금 커밋에서 보류 중인 스크롤 앵커를 소비해도 되는가.
 * - fetchOlder 요청으로 잡은 앵커(anchorAfterRev != null): 실제로 과거 이벤트가 앞에 붙어 prependRev가 증가했을 때만 소비한다.
 *   (로딩 중 라이브 이벤트나, 실패·빈 페이지로 olderLoading만 false로 내려간 커밋에서는 소비하지 않는다.)
 * - 로컬 창 확장으로 잡은 앵커(anchorAfterRev == null): 서버 olderLoading과 무관하게 소비한다.
 */
export function canApplyPrependAnchor(
  s: OlderLoadState,
  prependRev: number | undefined,
  hasAnchor: boolean,
): boolean {
  if (!hasAnchor) return false
  if (s.anchorAfterRev == null) return true
  return (prependRev ?? 0) > s.anchorAfterRev
}
