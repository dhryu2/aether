import { createContext, useContext, useId, useRef, type MouseEvent , type ReactNode } from 'react'
import { MoreVertical } from 'lucide-react'
import { actions, useStore } from '../lib/store'
import type { SessionListItem } from '../lib/types'
import { canCopy, copyWithNotice } from '../lib/copyNotice'
import { useT } from '../lib/i18n'
import { IconButton } from './ui'
import { HandoffMenuItems, ReviewMenuItem } from './HandoffMenuItems'
import { C, R } from '../design/tokens'

type WorkMenuActions = {
  session: SessionListItem
  /** 대화를 마크다운 파일로 받기. 실행 id가 없는 줄(아직 안 돈 채널)은 안 준다. */
  onExport?: () => void
  /** 보관/보관 해제 토글 실행. 실행 id가 없는 줄은 안 준다. */
  onArchive?: () => void
  /** 일하는 중·대기·뒤 작업 중이라 지금은 보관할 수 없다. */
  archiveBlocked?: boolean
  onRename?: (e: MouseEvent) => void
  onReset: (e: MouseEvent) => void
  onDelete: (e: MouseEvent) => void
}

export function WorkMenu({ size, ...items }: WorkMenuActions & { size: number }) {
  const t = useT()
  const st = useStore()
  const button = useRef<HTMLButtonElement>(null)
  // 목록이 스크롤 칸에 갇혀 잘리지 않도록 우클릭 메뉴와 같은 맨 위 한 벌(shell/ContextMenu.tsx)로 연다.
  //   그 메뉴의 바깥 누르기 닫기는 이 버튼을 건너뛴다(같은 버튼을 다시 누르면 닫히게 — 여기서 연다/닫는다).
  const anchor = (button.current?.closest<HTMLElement>('[data-room-id]') ?? button.current) ?? undefined
  const open = !!anchor && st.contextMenu?.anchor === anchor

  return (
    <div className="relative" onClick={(e) => e.stopPropagation()}>
      <IconButton
        ref={button}
        type="button"
        className="card-action"
        size={size}
        data-session-opt="work-menu"
        aria-expanded={open}
        aria-haspopup="menu"
        label={t('nav.session.menu')}
        title={t('nav.session.menu')}
        onClick={(e) => {
          e.stopPropagation()
          if (open) return actions.closeContextMenu()
          const rect = e.currentTarget.getBoundingClientRect()
          actions.openContextMenu({
            // 메뉴 오른쪽 끝을 버튼 오른쪽 끝에 맞춘다(최소 너비 188). 화면 밖이면 ContextMenu가 안쪽으로 민다.
            x: rect.right - 188,
            y: rect.bottom + 6,
            items: <WorkMenuItems {...items} close={actions.closeContextMenu} />,
            anchor: e.currentTarget.closest<HTMLElement>('[data-room-id]') ?? e.currentTarget,
            byKeyboard: e.detail === 0,
          })
        }}
      >
        <MoreVertical size={14} />
      </IconButton>
    </div>
  )
}

/** 세션 메뉴의 항목들. 점 메뉴(WorkMenu)와 우클릭 메뉴가 같이 쓴다. close는 항목을 누르면 부르는 닫기 함수. */
export function WorkMenuItems({
  session,
  onRename,
  onReset,
  onDelete,
  onExport,
  onArchive,
  archiveBlocked,
  close,
}: WorkMenuActions & { close: () => void }) {
  const t = useT()
  const st = useStore()
  const busyNoteId = useId()
  const resetNoteId = useId()

  const run = (e: MouseEvent, fn: (ev: MouseEvent) => void) => {
    e.stopPropagation()
    close()
    fn(e)
  }

  return (
    <>
      {st.isWide && session.id !== st.activeId && session.status !== 'corrupted' && (
        <MenuItem
          data-session-opt="open-beside"
          onClick={(e) => run(e, () => actions.openBeside(session.id))}
        >
          {t('nav.session.openBeside')}
        </MenuItem>
      )}
      {onRename && <MenuItem onClick={(e) => run(e, onRename)}>{t('nav.session.rename')}</MenuItem>}
      {onExport && (
        <MenuItem data-session-opt="export" onClick={(e) => run(e, onExport)}>
          {t('nav.topbar.export')}
        </MenuItem>
      )}
      {session.cwd && canCopy() && (
        <MenuItem data-session-opt="copy-path" onClick={(e) => run(e, () => void copyWithNotice(session.cwd))}>
          {t('menu.copyFolderPath')}
        </MenuItem>
      )}
      <HandoffMenuItems id={session.id} close={close} />
      <ReviewMenuItem id={session.id} close={close} />
      {session.isolated && (
        <>
          <MenuItem
            data-session-opt="workspace-apply"
            onClick={(e) => run(e, () => void actions.applyWorkspace(session.id))}
          >
            {t('nav.topbar.workspaceApply')}
          </MenuItem>
          <MenuItem
            data-session-opt="workspace-discard"
            danger
            onClick={(e) => run(e, () => actions.requestDiscard(session))}
          >
            {t('nav.topbar.workspaceDiscard')}
          </MenuItem>
        </>
      )}
      {session.status !== 'corrupted' && (
        <>
          {/* 초기화는 먼저 지금 세션을 보관하므로 보관이 막힌 동안은 쓸 수 없다. */}
          <MenuItem disabled={archiveBlocked} aria-describedby={archiveBlocked ? resetNoteId : undefined} onClick={(e) => run(e, onReset)}>{t('nav.session.reset')}</MenuItem>
          {archiveBlocked && (
            <span id={resetNoteId} style={{ padding: '0 10px 4px', fontSize: 12, color: C.label3 }}>{t('nav.session.resetBusy')}</span>
          )}
        </>
      )}
      {onArchive && (session.archivedAt ? (
        <MenuItem data-session-opt="unarchive" onClick={(e) => run(e, onArchive)}>
          {t('nav.session.unarchive')}
        </MenuItem>
      ) : (
        <>
          <MenuItem data-session-opt="archive" disabled={archiveBlocked} aria-describedby={archiveBlocked ? busyNoteId : undefined} onClick={(e) => run(e, onArchive)}>
            {t('nav.session.archive')}
          </MenuItem>
          {archiveBlocked && (
            <span id={busyNoteId} style={{ padding: '0 10px 4px', fontSize: 12, color: C.label3 }}>{t('nav.session.archiveBusy')}</span>
          )}
        </>
      ))}
      <div role="separator" style={{ height: 0.5, margin: '5px 4px', background: C.sep }} />
      <MenuItem danger onClick={(e) => run(e, onDelete)}>{t('nav.session.delete')}</MenuItem>
    </>
  )
}

/** 우클릭 메뉴(shell/ContextMenu.tsx)가 넣는 닫기 함수. 항목이 자기 일을 한 뒤에 부른다. 점 메뉴에는 없다. */
export const MenuCloseCtx = createContext<(() => void) | null>(null)

export function MenuItem({
  children,
  onClick,
  danger,
  disabled,
  keepMenu,
  ...rest
}: {
  children: ReactNode
  onClick: (e: MouseEvent<HTMLButtonElement>) => void
  /** 하나를 고르는 목록이면 menuitemradio로 바꾸고 aria-checked를 함께 준다. */
  role?: 'menuitemradio'
  'aria-checked'?: boolean
  danger?: boolean
  /** 눌러도 아무 일 없고 회색으로 보인다(포커스는 남겨 낭독기가 읽게 한다). */
  disabled?: boolean
  /** 우클릭 메뉴에서 눌러도 메뉴를 닫지 않는다(같은 메뉴 안에서 목록을 바꾸는 항목). */
  keepMenu?: boolean
  'data-session-opt'?: string
  'aria-describedby'?: string
}) {
  const closeMenu = useContext(MenuCloseCtx)
  return (
    <button
      type="button"
      role="menuitem"
      aria-disabled={disabled || undefined}
      onClick={disabled ? (e) => e.stopPropagation() : (e) => {
        onClick(e)
        if (!keepMenu) closeMenu?.()
      }}
      className={disabled ? 'menu-row-off w-full text-left' : 'menu-row w-full text-left'}
      style={{
        borderRadius: R.sm,
        padding: '8px 10px',
        fontSize: 13,
        fontWeight: 600,
        color: disabled ? C.label3 : danger ? C.del : C.label,
        cursor: disabled ? 'default' : 'pointer',
      }}
      {...rest}
    >
      {children}
    </button>
  )
}
