// 당겨서 새로고침 상태 표시기(원형 떠 있는 알약).
import { RefreshCw } from 'lucide-react'
import { C, R, SH } from '../../design/tokens'
import { PULL_THRESHOLD } from '../../lib/edgeSwipe'
import type { PullState } from './usePullToRefresh'

/** topOffset: 위쪽을 가리는 머리 막이 있으면 그 높이. 표시기가 막 아래에서 내려온다. */
export function PullRefreshIndicator({ state, topOffset = '0px' }: { state: PullState; topOffset?: string }) {
  const visible = state.distance > 4 || state.refreshing
  const ready = state.distance >= PULL_THRESHOLD || state.refreshing
  const ratio = Math.min(1, state.distance / PULL_THRESHOLD)
  const y = state.refreshing ? 12 : Math.round(state.distance * 0.72 - 36)
  return (
    <div
      aria-hidden={!state.refreshing}
      role={state.refreshing ? 'status' : undefined}
      className="pull-pill"
      data-pulling={state.pulling ? '1' : '0'}
      style={{
        position: 'absolute',
        top: topOffset,
        left: '50%',
        zIndex: 4,
        width: 34,
        height: 34,
        marginLeft: -17,
        borderRadius: R.full,
        background: C.cellHi,
        border: `0.5px solid ${C.sep}`,
        boxShadow: SH.popover,
        display: 'grid',
        placeItems: 'center',
        pointerEvents: 'none',
        opacity: visible ? Math.min(1, ratio * 1.25) : 0,
        transform: `translate3d(0, ${y}px, 0) scale(${state.refreshing ? 1 : 0.8 + ratio * 0.2})`,
        color: ready ? C.tint : C.label3,
      }}
    >
      <RefreshCw
        size={16}
        style={
          state.refreshing
            ? { animation: 'spin 0.8s linear infinite' }
            : { transform: `rotate(${Math.round(ratio * 180)}deg)` }
        }
      />
    </div>
  )
}
