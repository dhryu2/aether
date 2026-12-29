// 폰 홈 세 탭(대기 · 세션 · 프로젝트)이 함께 쓰는 머리. 탭 화면 위에 한 벌만 떠 있다.
//   탭을 밀면 제목만 손가락을 따라 바뀌고(--home-tab-pos), 새 세션과 설정 버튼은 제자리에 있다.
//   스크롤하면 나타나는 유리 막은 탭 화면마다 따로 둔다(HomeGlass). 이 머리는 막 위에 얹힌다.
import type { CSSProperties } from 'react'
import { Plus, Settings } from 'lucide-react'
import { actions, useStoreSelector } from '../../lib/store'
import { inboxRows } from '../../lib/activityInbox'
import { openWithZoom } from '../../lib/zoomTransition'
import { useT } from '../../lib/i18n'
import { C } from '../../design/tokens'
import { IconButton } from '../ui'
import { ConnectionIndicator } from '../ConnectionIndicator'
import { ServerSwitchButton } from '../ServerSwitchButton'
import { preloadSettings } from './preloadSettings'
import { HOME_HEAD_H } from './homeLayout'
import { MOBILE_TOP_TABS } from './useHomeTabSwipe'

/** 탭 화면 안의 유리 막. --scroll-p는 useScrollCollapse가 부모에 쓴다. */
export function HomeGlass() {
  return <div className="scroll-glass-bar" aria-hidden style={{ height: HOME_HEAD_H }} />
}

export function HomeHead() {
  const t = useT()
  const tab = useStoreSelector((s) => s.mobileTopTab)
  const conn = useStoreSelector((s) => s.conn)
  const waiting = useStoreSelector((s) => (s.presenceLive ? inboxRows(s.rooms).length : 0))
  const at = Math.max(0, MOBILE_TOP_TABS.indexOf(tab))
  return (
    <div
      className="home-head flex items-center"
      data-home-tab={tab}
      style={{ height: HOME_HEAD_H, padding: 'env(safe-area-inset-top) 10px 0 16px', '--tab': at } as CSSProperties}
    >
      <div className="home-titles">
        {MOBILE_TOP_TABS.map((id, i) => {
          const on = id === tab
          const Title = on ? 'h1' : 'span'
          return (
            <Title key={id} className="home-title" aria-hidden={on ? undefined : true} style={{ '--i': i } as CSSProperties}>
              {t(`nav.mobile.tab.${id}`)}
              {id === 'waiting' && waiting > 0 && <span className="tabular-nums" style={{ marginLeft: 7, fontSize: 18, fontWeight: 600, color: C.attn }}>{waiting}</span>}
              {on && conn !== 'connected' && <span style={{ display: 'inline-flex', marginLeft: 8, verticalAlign: 'middle' }}><ConnectionIndicator state={conn} compact /></span>}
            </Title>
          )
        })}
      </div>
      <ServerSwitchButton size={44} iconSize={21} showName />
      <IconButton
        type="button"
        label={t('nav.session.new')}
        data-session-opt="new-work"
        data-zoom-trigger="new-session"
        onClick={(e) => openWithZoom(e.currentTarget, 'new-session', () => actions.openModal())}
        className="press icon-ghost"
        size={44}
        color={C.label2}
        lift={false}
      >
        <Plus size={23} />
      </IconButton>
      <IconButton
        type="button"
        label={t('nav.topbar.settings')}
        data-zoom-trigger="settings"
        onPointerDown={preloadSettings}
        onClick={(e) => openWithZoom(e.currentTarget, 'settings', () => actions.openSettings())}
        className="press icon-ghost"
        size={44}
        color={C.label2}
        lift={false}
      >
        <Settings size={21} />
      </IconButton>
    </div>
  )
}
