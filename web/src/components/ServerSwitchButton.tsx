// 보는 Aether 서버를 바꾸는 버튼. 등록한 원격 서버가 있거나 원격을 보는 중일 때만 그린다.
import { ArrowLeftRight, Check, ChevronsUpDown } from 'lucide-react'
import type { RemoteServerStatus } from '@shared/http'
import { actions, useStore, useStoreSelector } from '../lib/store'
import { useT } from '../lib/i18n'
import { C, R } from '../design/tokens'
import { Dot, IconButton } from './ui'
import { MenuItem } from './WorkMenu'

const STATUS_COLOR: Record<RemoteServerStatus, string> = { online: C.ok, offline: C.label3, auth_required: C.attn, unknown: C.label3 }
const MENU_W = 232

/** 서버 전환 메뉴를 연다. left·right는 버튼 아래에 그쪽 끝을 맞추고, rail은 접힌 목록 기둥의 오른쪽에 연다. */
export function openServerSwitchMenu(anchor: HTMLElement, align: 'left' | 'right' | 'rail', byKeyboard: boolean) {
  const rect = anchor.getBoundingClientRect()
  actions.openContextMenu({
    x: align === 'left' ? rect.left : align === 'right' ? rect.right - MENU_W : rect.right + 8,
    y: align === 'rail' ? rect.top : rect.bottom + 6,
    anchor,
    byKeyboard,
    items: <ServerMenuItems />,
  })
}

export function ServerSwitchButton({ variant, size = 36, iconSize = 18 }: { variant: 'bar' | 'pill' | 'icon'; size?: number; iconSize?: number }) {
  const t = useT()
  const remotes = useStoreSelector((s) => s.remotes)
  const activeId = useStoreSelector((s) => s.activeRemoteId)
  const selfName = useStoreSelector((s) => s.selfName)
  if (!remotes.length && !activeId) return null
  const active = remotes.find((r) => r.id === activeId)
  const name = activeId ? (active?.name ?? '') : (selfName || t('nav.servers.self'))
  // 원격을 볼 때 주 서버의 대기 수는 알 수 없어 다른 원격 것만 센다.
  const waiting = remotes.reduce((n, r) => (r.id === activeId ? n : n + r.waitingCount), 0)
  const label = t('nav.servers.switchLabel', { name }) + (waiting ? t('nav.servers.attention', { n: waiting }) : '')
  const open = (align: 'left' | 'right' | 'rail') => (e: { currentTarget: HTMLElement; detail: number }) =>
    openServerSwitchMenu(e.currentTarget, align, e.detail === 0)
  const bar = variant === 'bar'
  const badge = waiting > 0 && (
    <span className="count-badge" aria-hidden style={bar ? { flexShrink: 0 } : { position: 'absolute', top: -2, right: -2 }}>{waiting > 99 ? '99+' : waiting}</span>
  )
  if (variant === 'icon') {
    return (
      <span className="relative inline-flex" style={{ flexShrink: 0, pointerEvents: 'auto', borderRadius: R.full, background: activeId ? C.tintSoft : undefined }}>
        <IconButton
          type="button"
          data-server-switch
          label={label}
          title={activeId ? name : t('nav.servers.switch')}
          aria-haspopup="menu"
          className="hit-44 press icon-ghost"
          size={size}
          color={activeId ? C.tint : C.label2}
          lift={false}
          onClick={open('rail')}
        >
          <ArrowLeftRight size={iconSize} />
        </IconButton>
        {badge}
      </span>
    )
  }
  const dot = <Dot color={activeId ? STATUS_COLOR[active?.status ?? 'unknown'] : C.ok} size={bar ? 7 : 6} />
  const chevron = <ChevronsUpDown size={bar ? 15 : 13} aria-hidden style={{ flexShrink: 0, color: activeId ? C.tint : C.label2 }} />
  return (
    <button
      type="button"
      data-server-switch
      aria-label={label}
      title={name}
      aria-haspopup="menu"
      className="press hit-44 relative inline-flex items-center"
      onClick={open(bar ? 'left' : 'right')}
      style={{
        ...(bar ? { width: '100%', height: 36, gap: 8, borderRadius: R.sm } : { height: 32, gap: 5, borderRadius: R.full }),
        flexShrink: 0,
        padding: '0 10px',
        border: 'none',
        background: activeId ? C.tintSoft : C.fill,
        color: activeId ? C.tint : C.label,
        cursor: 'pointer',
      }}
    >
      {dot}
      {bar
        ? <span className="truncate" style={{ flex: 1, minWidth: 0, textAlign: 'left', fontSize: 13.5, fontWeight: 600 }}>{name}</span>
        : <span className="truncate" style={{ maxWidth: 84, fontSize: 13, fontWeight: 600 }}>{name}</span>}
      {bar && activeId && <span style={{ flexShrink: 0, fontSize: 11.5, fontWeight: 500, color: C.tint }}>{t('nav.servers.remoteTag')}</span>}
      {bar ? <>{badge}{chevron}</> : <>{chevron}{badge}</>}
    </button>
  )
}

/** 메뉴가 열려 있는 동안에도 상태가 갱신되도록 스토어를 직접 읽는다. */
function ServerMenuItems() {
  const t = useT()
  const { remotes, activeRemoteId, selfName } = useStore()
  const rows = [
    { id: null, name: selfName || t('nav.servers.self'), status: undefined, waitingCount: 0 },
    ...remotes,
  ]
  return (
    <>
      {rows.map((r) => {
        const current = r.id === activeRemoteId
        const state = current ? t('nav.servers.viewing') : r.status ? t(`nav.servers.status.${r.status}`) : t('nav.servers.self')
        return (
          <MenuItem
            key={r.id ?? 'self'}
            role="menuitemradio"
            aria-checked={current}
            onClick={() => {
              if (current) return
              if (r.id && r.status === 'auth_required') actions.openServerSettings(r.id)
              else void actions.switchServer(r.id)
            }}
          >
            <span className="flex items-center" style={{ gap: 8, minHeight: 32 }}>
              <span style={{ width: 14, flexShrink: 0 }}>{current && <Check size={14} aria-hidden />}</span>
              <span className="flex min-w-0 flex-col" style={{ flex: 1, gap: 2, maxWidth: 220 }}>
                <span className="truncate">{r.name}</span>
                <span className="inline-flex items-center" style={{ gap: 5, fontSize: 12, fontWeight: 400, color: C.label2 }}>
                  {r.status && <Dot color={STATUS_COLOR[r.status]} size={7} />}
                  {state}
                </span>
              </span>
              {r.waitingCount > 0 && <span className="count-badge" style={{ flexShrink: 0 }}>{t('nav.servers.waiting', { n: r.waitingCount > 99 ? '99+' : r.waitingCount })}</span>}
            </span>
          </MenuItem>
        )
      })}
      <div aria-hidden style={{ height: 1, margin: '4px 8px', background: C.sepSoft }} />
      <MenuItem onClick={() => actions.openServerSettings()}>{t('nav.servers.manage')}</MenuItem>
    </>
  )
}
