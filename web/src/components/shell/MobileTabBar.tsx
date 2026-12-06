// 모바일 상위 화면 하단 탭 막대(기다림 · 세션 · 검토).
//   대화방(mobileInChat)에 들어가면 숨겨서 키보드와 입력창 가시 영역을 확보한다.
import { Bell, ClipboardCheck, MessageSquare } from 'lucide-react'
import { actions, useStoreSelector, type MobileTopTab } from '../../lib/store'
import { inboxRows } from '../../lib/activityInbox'
import { useT } from '../../lib/i18n'
import { C, R } from '../../design/tokens'

const TABS: { id: MobileTopTab; labelKey: string; Icon: typeof Bell }[] = [
  { id: 'waiting', labelKey: 'nav.mobile.tab.waiting', Icon: Bell },
  { id: 'sessions', labelKey: 'nav.mobile.tab.sessions', Icon: MessageSquare },
  { id: 'review', labelKey: 'nav.mobile.tab.review', Icon: ClipboardCheck },
]

export function MobileTabBar() {
  const t = useT()
  const tab = useStoreSelector((s) => s.mobileTopTab)
  const waitingCount = useStoreSelector((s) => (s.presenceLive ? inboxRows(s.rooms).length : 0))
  const reviewCount = useStoreSelector((s) => s.reviewCount)

  return (
    <nav
      aria-label="Aether"
      data-mobile-tabbar=""
      style={{
        flexShrink: 0,
        display: 'grid',
        gridTemplateColumns: 'repeat(3, 1fr)',
        gap: 6,
        padding: '8px 12px max(10px, env(safe-area-inset-bottom))',
        background: C.cell,
        borderTop: `0.5px solid ${C.sep}`,
      }}
    >
      {TABS.map(({ id, labelKey, Icon }) => {
        const active = tab === id
        const badge = id === 'waiting' ? waitingCount : id === 'review' ? reviewCount : 0
        return (
          <button
            key={id}
            type="button"
            aria-current={active ? 'page' : undefined}
            data-mobile-tab={id}
            onClick={() => actions.setMobileTopTab(id)}
            className="press flex flex-col items-center justify-center"
            style={{
              position: 'relative',
              minHeight: 48,
              gap: 3,
              border: 'none',
              borderRadius: R.field,
              background: active ? C.tintSoft : 'transparent',
              color: active ? C.tint : C.label2,
              fontSize: 11.5,
              fontWeight: active ? 600 : 500,
              cursor: 'pointer',
            }}
          >
            <span style={{ position: 'relative', display: 'inline-flex' }}>
              <Icon size={20} aria-hidden />
              {badge > 0 && (
                <span
                  className="count-badge"
                  style={{
                    position: 'absolute',
                    top: -5,
                    right: -11,
                    background: id === 'waiting' ? C.attn : C.tintFill,
                  }}
                >
                  {badge > 99 ? '99+' : badge}
                </span>
              )}
            </span>
            <span>{t(labelKey)}</span>
          </button>
        )
      })}
    </nav>
  )
}
