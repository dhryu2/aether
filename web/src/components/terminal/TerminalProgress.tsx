// 대화 ↔ 터미널 전환 중 본문 자리에 보이는 진행 화면. 0.4초 안에 끝나면 아무것도 그리지 않는다(번쩍임 방지).
import { Info } from 'lucide-react'
import { useDelayedFlag } from '../../lib/hooks'
import { useT } from '../../lib/i18n'
import { C } from '../../design/tokens'
import { Spinner } from '../ui'

export function TerminalProgress({ phase }: { phase: 'starting' | 'stopping' }) {
  const t = useT()
  const show = useDelayedFlag(true, 400)
  if (!show) return <div className="flex-1" />
  return (
    <div
      role="status"
      aria-busy="true"
      className="flex min-h-0 flex-1 flex-col items-center justify-center"
      style={{ gap: 10, padding: 24, textAlign: 'center' }}
    >
      <Spinner size={22} thickness={2.5} />
      <div style={{ fontSize: 15, fontWeight: 600, color: C.label }}>{t('session.terminal.progress.title')}</div>
      <div style={{ fontSize: 13, lineHeight: 1.4, color: C.label2 }}>{t(`session.terminal.progress.${phase}`)}</div>
      {phase === 'starting' && (
        <div className="flex items-center" style={{ gap: 6, fontSize: 12.5, color: C.label3 }}>
          <Info size={13} aria-hidden />
          {t('session.terminal.approvalNote')}
        </div>
      )}
    </div>
  )
}
