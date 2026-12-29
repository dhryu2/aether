// 원격 서버를 볼 때의 돌아갈 길. 연결이 막힌 안내(재연결 덮개, 빈 화면, 연결 표시)가 함께 쓴다.
import { actions, useStoreSelector } from '../lib/store'
import { useT } from '../lib/i18n'
import { Button } from './ui'

export function RemoteEscape() {
  const t = useT()
  const id = useStoreSelector((s) => s.activeRemoteId)
  const selfName = useStoreSelector((s) => s.selfName)
  const needsLogin = useStoreSelector((s) => s.connDiagnosis?.kind === 'remote_auth_required' || s.remotes.some((r) => r.id === s.activeRemoteId && r.status === 'auth_required'))
  if (!id) return null
  return (
    <div className="flex flex-wrap items-center justify-center" style={{ gap: 8 }}>
      <Button type="button" tone="gray" height={44} paddingX={16} fontSize={14} onClick={() => void actions.switchServer(null)}>
        {t('nav.servers.back', { name: selfName || t('nav.servers.self') })}
      </Button>
      {needsLogin && (
        <Button type="button" tone="primary" height={44} paddingX={16} fontSize={14} onClick={() => actions.openServerSettings(id)}>
          {t('nav.servers.relogin')}
        </Button>
      )}
    </div>
  )
}
