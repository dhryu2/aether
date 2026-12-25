// 저장해 둔 다른 Aether 서버로 가는 버튼. 북마크가 없으면 그리지 않는다.
import { useSyncExternalStore } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { actions } from '../lib/store'
import { useT } from '../lib/i18n'
import { isCurrentServer, readBookmarks, subscribeBookmarks } from '../lib/serverBookmarks'
import { C } from '../design/tokens'
import { IconButton } from './ui'
import { MenuItem } from './WorkMenu'

export function ServerSwitchButton({ size, iconSize }: { size: number; iconSize: number }) {
  const t = useT()
  const list = useSyncExternalStore(subscribeBookmarks, readBookmarks)
  if (list.length === 0) return null
  return (
    <IconButton
      type="button"
      label={t('nav.servers.switch')}
      title={t('nav.servers.switch')}
      aria-haspopup="menu"
      className="hit-44 press icon-ghost"
      size={size}
      color={C.label2}
      lift={false}
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect()
        actions.openContextMenu({
          x: rect.right - 188,
          y: rect.bottom + 6,
          anchor: e.currentTarget,
          byKeyboard: e.detail === 0,
          items: list.map((b) => {
            const current = isCurrentServer(b.url, window.location.origin)
            return (
              <MenuItem key={b.id} disabled={current} onClick={() => window.location.assign(b.url)}>
                {current ? `${b.name} · ${t('nav.servers.current')}` : b.name}
              </MenuItem>
            )
          }),
        })
      }}
    >
      <ArrowLeftRight size={iconSize} />
    </IconButton>
  )
}
