// 지연 로딩 자리표시. 빨리 받으면 아무것도 안 보이고, 200ms를 넘기면 진행 표시를 그린다.
import { useT } from '../../lib/i18n'
import { useDelayedFlag, useEscape, useScrimClose } from '../../lib/hooks'
import { Spinner } from '../ui'

const DELAY_MS = 200

export function SuspenseFallback() {
  const t = useT()
  const show = useDelayedFlag(true, DELAY_MS)
  return (
    <div role="status" aria-label={show ? t('common.loading') : undefined} className="flex min-h-0 flex-1 items-center justify-center">
      {show && <Spinner />}
    </div>
  )
}

/** 창을 받는 동안의 자리. 받기가 느려도 Esc와 바깥 누름으로 닫을 수 있다. */
export function OverlayFallback({ onClose, zIndex }: { onClose: () => void; zIndex: number }) {
  useEscape(true, onClose)
  const scrim = useScrimClose(onClose)
  return (
    <div className="flex" style={{ position: 'fixed', inset: 0, zIndex }} {...scrim}>
      {/* 가운데 진행 표시를 눌러도 막 누름으로 치게 눌림을 통과시킨다. */}
      <div className="flex flex-1" style={{ pointerEvents: 'none' }}>
        <SuspenseFallback />
      </div>
    </div>
  )
}
