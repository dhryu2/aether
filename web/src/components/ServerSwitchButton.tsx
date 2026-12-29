// 보는 Aether 서버를 바꾸는 버튼. 등록한 원격 서버가 있거나 원격을 보는 중일 때만 그린다.
import { ArrowLeftRight, Check } from 'lucide-react'
import type { RemoteServerStatus } from '@shared/http'
import { actions, useStore, useStoreSelector } from '../lib/store'
import { useT } from '../lib/i18n'
import { C, R } from '../design/tokens'
import { Dot, IconButton } from './ui'
import { MenuItem } from './WorkMenu'

const STATUS_COLOR: Record<RemoteServerStatus, string> = { online: C.ok, offline: C.label3, auth_required: C.attn, unknown: C.label3 }
const NAME_W = 96 // 폰 머리의 제목이 밀리지 않는 폭

export function ServerSwitchButton({ size, iconSize, showName }: { size: number; iconSize: number; showName?: boolean }) {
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
  const open = (e: { currentTarget: HTMLElement; detail: number }) => {
    const rect = e.currentTarget.getBoundingClientRect()
    actions.openContextMenu({
      x: rect.right - 232,
      y: rect.bottom + 6,
      anchor: e.currentTarget,
      byKeyboard: e.detail === 0,
      items: <ServerMenuItems />,
    })
  }
  const badge = waiting > 0 && (
    <span className="count-badge" aria-hidden style={{ position: 'absolute', top: -2, right: -2 }}>{waiting > 99 ? '99+' : waiting}</span>
  )
  if (activeId && showName) {
    return (
      <button
        type="button"
        data-server-switch
        aria-label={label}
        title={name}
        aria-haspopup="menu"
        className="press hit-44 relative inline-flex items-center"
        onClick={open}
        style={{ gap: 6, height: 32, flexShrink: 0, padding: '0 10px', border: 'none', borderRadius: R.full, background: C.tintSoft, color: C.tint, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
      >
        <ArrowLeftRight size={15} aria-hidden style={{ flexShrink: 0 }} />
        <span className="truncate" style={{ maxWidth: NAME_W }}>{name}</span>
        {badge}
      </button>
    )
  }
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
        onClick={open}
      >
        <ArrowLeftRight size={iconSize} />
      </IconButton>
      {badge}
    </span>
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
