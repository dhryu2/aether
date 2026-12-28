// 터미널 창을 처음 열 때 받는 지연 로딩 자리. xterm이 커서 대화만 쓰는 사람은 받지 않는다.
//   받기에 실패하면(서버 빌드가 바뀌어 옛 파일이 없어진 탭 등) 앱을 멈추지 않고 안내와 다시 시도를 보인다.
import { lazy, Suspense, useState, type ComponentType } from 'react'
import { reportClientError } from '../../lib/errorReporting'
import { useT } from '../../lib/i18n'
import { C } from '../../design/tokens'
import { Button } from '../ui'
import { SuspenseFallback } from '../shell/SuspenseFallback'

type Props = { sessionId: string }

// React.lazy는 실패를 기억하므로 다시 시도할 때 새로 만든다.
function make() {
  return lazy<ComponentType<Props>>(() => import('./TerminalPane').catch((error: unknown) => {
    reportClientError(error, { operation: 'ui.terminal.load' })
    return { default: LoadFailed }
  }))
}
let Pane = make()

function LoadFailed({ sessionId }: Props) {
  const t = useT()
  const [again, setAgain] = useState(false)
  if (again) return <TerminalSlot sessionId={sessionId} />
  return (
    <div role="alert" className="flex min-h-0 flex-1 flex-col items-center justify-center" style={{ gap: 12, padding: 24, textAlign: 'center' }}>
      <div style={{ fontSize: 14, color: C.label2 }}>{t('session.terminal.loadFailed')}</div>
      <Button tone="primary" height={36} paddingX={16} onClick={() => { Pane = make(); setAgain(true) }}>{t('session.terminal.retry')}</Button>
    </div>
  )
}

export function TerminalSlot({ sessionId }: Props) {
  return <Suspense fallback={<SuspenseFallback />}><Pane sessionId={sessionId} /></Suspense>
}
