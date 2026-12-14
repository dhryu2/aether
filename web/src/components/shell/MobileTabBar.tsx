// 모바일 상위 화면 하단 탭 막대(기다림 · 세션 · 검토).
//   상위 층 안에서 콘텐츠 위에 떠 있는 유리 캡슐이다. 대화방은 별도 층이라 탭 막대와 겹치지 않는다.
import { Bell, ClipboardCheck, MessageSquare } from 'lucide-react'
import { actions, useStoreSelector, type MobileTopTab } from '../../lib/store'
import { inboxRows } from '../../lib/activityInbox'
import { useT } from '../../lib/i18n'
import { C, R } from '../../design/tokens'

const GAP = 4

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
      className="glass"
      style={{
        position: 'absolute',
        left: 12,
        right: 12,
        bottom: 'max(10px, env(safe-area-inset-bottom))',
        zIndex: 5,
        display: 'grid',
        gridTemplateColumns: 'repeat(3, 1fr)',
        gap: GAP,
        padding: 4,
        borderRadius: R.full,
      }}
    >
      {/* 선택 알약 — 칸 폭은 같아서 자기 폭(100%)+간격만큼씩 옮기면 된다. 재지 않으므로 첫 그림부터 제자리다. */}
      <span
        aria-hidden
        className="mtab-pill"
        style={{
          position: 'absolute',
          left: 4,
          top: 4,
          bottom: 4,
          width: `calc((100% - 8px - ${2 * GAP}px) / 3)`,
          transform: `translateX(calc(var(--home-tab-pos, ${Math.max(0, TABS.findIndex((x) => x.id === tab))}) * (100% + ${GAP}px)))`,
          borderRadius: R.full,
          background: C.tintSoft,
          pointerEvents: 'none',
        }}
      />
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
              minHeight: 52,
              gap: 3,
              border: 'none',
              borderRadius: R.full,
              background: 'transparent',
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
