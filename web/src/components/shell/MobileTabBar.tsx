// 모바일 상위 화면 하단 탭 막대(기다림 · 세션 · 프로젝트).
//   상위 층 안에서 콘텐츠 위에 떠 있는 유리 캡슐이다. 대화방은 별도 층이라 탭 막대와 겹치지 않는다.
import { Bell, Folder, FolderGit2, MessageSquare } from 'lucide-react'
import { actions, useStoreSelector, type MobileTopTab } from '../../lib/store'
import { inboxRows } from '../../lib/activityInbox'
import { useT } from '../../lib/i18n'
import { C, R } from '../../design/tokens'
import { IconSwap } from '../ui'

const GAP = 4

// Filled = 고른 탭의 채운 아이콘. FolderGit2는 채우면 안쪽 선이 묻혀 보통 폴더를 쓴다.
const TABS: { id: MobileTopTab; labelKey: string; Icon: typeof Bell; Filled: typeof Bell }[] = [
  { id: 'waiting', labelKey: 'nav.mobile.tab.waiting', Icon: Bell, Filled: Bell },
  { id: 'sessions', labelKey: 'nav.mobile.tab.sessions', Icon: MessageSquare, Filled: MessageSquare },
  { id: 'review', labelKey: 'nav.mobile.tab.review', Icon: FolderGit2, Filled: Folder },
]

export function MobileTabBar() {
  const t = useT()
  const tab = useStoreSelector((s) => s.mobileTopTab)
  const waitingCount = useStoreSelector((s) => (s.presenceLive ? inboxRows(s.rooms).length : 0))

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
      {TABS.map(({ id, labelKey, Icon, Filled }) => {
        const active = tab === id
        const badge = id === 'waiting' ? waitingCount : 0
        return (
          <button
            key={id}
            type="button"
            aria-current={active ? 'page' : undefined}
            data-mobile-tab={id}
            onClick={() => {
              if (id === 'review' && tab === 'review') actions.closeMobileProject()
              actions.setMobileTopTab(id)
            }}
            className="mtab flex flex-col items-center justify-center"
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
            <span className="mtab-icon">
              <IconSwap on={active} off={<Icon size={20} />}><Filled size={20} fill="currentColor" /></IconSwap>
              {badge > 0 && (
                <span
                  className="count-badge"
                  style={{
                    position: 'absolute',
                    top: -5,
                    right: -11,
                    background: C.attn,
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
