// 모바일 상위 화면 '기다림' 탭 — 승인·질문·완료·실패 세션을 한곳에 모아 바로 확인·결정한다.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, CircleHelp, Clock, Hand, ShieldCheck, X, type LucideIcon } from 'lucide-react'
import { actions, useStore } from '../../lib/store'
import { inboxLabel, inboxRows, inlinePermissionOk, liveSelection, plainPreview, resolveInOrder } from '../../lib/activityInbox'
import { executionId } from '../../lib/workspaceRooms'
import { api } from '../../lib/api'
import { relTime } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { C, R } from '../../design/tokens'
import { Button } from '../ui'
import { WaitAge } from '../WaitAge'
import { InboxPermissions } from '../InboxPermissions'
import { titleFor } from '../PermissionCard'
import { ChamdingMascot } from '../ChamdingMascot'
import { HomeGlass } from './HomeHead'
import { HOME_HEAD_H } from './homeLayout'
import { PullRefreshIndicator } from './PullRefreshIndicator'
import { usePullToRefresh } from './usePullToRefresh'
import { useScrollCollapse } from './useScrollCollapse'
import type { PermissionRequest, WorkspaceRoom } from '../../lib/types'

/** 카드 앞의 상태 아이콘과 색. 아이콘은 세션 목록 줄과 같은 뜻으로 쓴다. */
function lookOf(row: WorkspaceRoom): { Icon: LucideIcon; color: string; soft: string } {
  if (row.attention === 'failed') return { Icon: X, color: C.del, soft: C.delSoft }
  if (row.attention === 'done') return { Icon: Check, color: C.ok, soft: C.okSoft }
  const kind = row.attentionKind
  const Icon = kind === 'question' ? CircleHelp : kind === 'permission' ? ShieldCheck : kind === 'rate_limit' ? Clock : Hand
  return { Icon, color: C.attn, soft: C.attnSoft }
}

export function MobileWaitingView() {
  const s = useStore()
  const t = useT()
  const items = s.presenceLive ? inboxRows(s.rooms) : []
  const [perms, setPerms] = useState<Record<string, PermissionRequest[]>>({})
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [resolving, setResolving] = useState<Record<string, 'allow' | 'deny'>>({})
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(0)

  const permIds = items.flatMap((r) => (r.attentionKind === 'permission' && executionId(r) ? [executionId(r)!] : []))
  const permKey = items
    .filter((r) => r.attentionKind === 'permission')
    .map((r) => `${executionId(r)}|${r.attentionSince}|${r.attentionPreview}`)
    .join(',')

  const refresh = (ids: string[]) =>
    Promise.all(
      [...new Set(ids)].map(async (id) => {
        try {
          const { pending } = await api.getPendingPermissions(id)
          setPerms((p) => ({ ...p, [id]: pending }))
        } catch {
          setPerms((p) => Object.fromEntries(Object.entries(p).filter(([k]) => k !== id)))
        }
      }),
    )

  useEffect(() => {
    if (permIds.length > 0) void refresh(permIds)
  }, [permKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const shownPerms = permIds.flatMap((id) => perms[id] ?? [])
  const showCheck = shownPerms.filter(inlinePermissionOk).length >= 2
  const picked = liveSelection(selected, shownPerms)

  const resolveOne = async (sessionId: string, permissionId: string, decision: 'allow' | 'deny') => {
    if (busy || resolving[permissionId]) return
    setResolving((cur) => ({ ...cur, [permissionId]: decision }))
    try {
      const r = await resolveInOrder([{ sessionId, permissionId }], (sid, pid) => api.resolvePermission(sid, pid, decision))
      setFailed(r.failed)
      if (r.failed > 0) actions.showError(t('nav.inbox.failedCount', { n: r.failed }))
      if (r.failed === 0) {
        setPerms((p) => ({ ...p, [sessionId]: (p[sessionId] ?? []).filter((x) => x.id !== permissionId) }))
      }
      await refresh([sessionId])
    } finally {
      setResolving((cur) => {
        const next = { ...cur }
        delete next[permissionId]
        return next
      })
    }
  }
  const allowPicked = () => {
    const ids = new Set(picked)
    const pairs = permIds.flatMap((sid) =>
      (perms[sid] ?? []).filter((x) => ids.has(x.id)).map((x) => ({ sessionId: sid, permissionId: x.id })),
    )
    actions.showConfirm({
      tone: 'warn',
      icon: ShieldCheck,
      title: t('nav.inbox.confirmTitle', { n: pairs.length }),
      message: t('nav.inbox.confirmMessage'),
      confirmLabel: t('nav.inbox.confirmLabel', { n: pairs.length }),
      onConfirm: async () => {
        setBusy(true)
        try {
          const r = await resolveInOrder(pairs, (sid, pid) => api.resolvePermission(sid, pid, 'allow'))
          setSelected(new Set())
          setFailed(r.failed)
          if (r.failed > 0) actions.showError(t('nav.inbox.failedCount', { n: r.failed }))
          await refresh(pairs.map((x) => x.sessionId))
        } finally {
          setBusy(false)
        }
      },
    })
  }

  const scrollRef = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null)
  const setScroller = useCallback((el: HTMLDivElement | null) => { scrollRef.current = el; setScrollEl(el) }, [])
  useScrollCollapse(scrollEl, wrapRef)
  const onPullRefresh = useCallback(async () => {
    await Promise.all([actions.refreshSessions(), permIds.length > 0 ? refresh(permIds) : Promise.resolve()])
  }, [permKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const pull = usePullToRefresh(scrollRef, onPullRefresh, s.isNarrow)

  const openRoom = (row: WorkspaceRoom) => {
    if (row.status === 'corrupted') return
    actions.selectSession(row.id)
  }

  return (
    <div ref={wrapRef} data-mobile-waiting="" className="relative flex min-h-0 flex-1 flex-col" style={{ background: C.bg }}>
      <HomeGlass />
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <PullRefreshIndicator state={pull} topOffset={HOME_HEAD_H} />
        <div ref={setScroller} className="scroll-area flex flex-1 flex-col overflow-y-auto" style={{ padding: `calc(${HOME_HEAD_H} + 2px) 14px calc(14px + var(--mobile-tabbar-h))` }}>
        {items.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center text-center" style={{ gap: 14, padding: '40px 20px' }}>
            <ChamdingMascot state="success" size={68} interactive playOnMount priority={1} />
            <div style={{ fontSize: 17, fontWeight: 600, color: C.label }}>{t('nav.mobile.waitingEmptyTitle')}</div>
            <div style={{ fontSize: 13.5, color: C.label3, maxWidth: 280, lineHeight: 1.5 }}>{t('nav.mobile.waitingEmptyDesc')}</div>
          </div>
        ) : (
          <div className="flex flex-col" style={{ gap: 10, flexShrink: 0 }}>
            {failed > 0 && (
              <div role="alert" style={{ padding: '10px 12px', borderRadius: R.field, background: C.delSoft, color: C.del, fontSize: 13 }}>
                {t('nav.inbox.failedCount', { n: failed })}
              </div>
            )}
            {picked.length > 0 && (
              <div className="flex items-center justify-between" style={{ padding: '8px 12px', borderRadius: R.field, background: C.cell, border: `0.5px solid ${C.sep}` }}>
                <span style={{ fontSize: 13, color: C.label2 }}>{t('nav.inbox.selected', { n: picked.length })}</span>
                <Button tone="primary" height={38} paddingX={14} fontSize={13} busy={busy} disabled={Object.keys(resolving).length > 0} onClick={allowPicked}>
                  {t('nav.inbox.allowSelected', { n: picked.length })}
                </Button>
              </div>
            )}
            {items.map((row) => {
              const exec = executionId(row)
              const rowPerms = exec ? perms[exec] : undefined
              // 바로 승인할 수 있는 요청만 카드 안에 펼친다. 나머지는 무엇인지 한 줄로 알리고 카드를 눌러 세션에서 본다.
              const inline = !!rowPerms?.some(inlinePermissionOk)
              const preview = rowPerms?.length
                ? rowPerms.map((p) => [titleFor(p).title, p.mutation?.path].filter(Boolean).join(' ')).join(', ')
                : plainPreview(row.attentionPreview ?? '')
              const label = inboxLabel(row.attention, row.attentionKind, s.locale)
              const look = lookOf(row)
              return (
                <article
                  key={row.id}
                  className="press-host"
                  style={{ background: C.cell, border: `0.5px solid ${C.sep}`, borderRadius: R.card, overflow: 'hidden' }}
                >
                  <button
                    type="button"
                    onClick={() => openRoom(row)}
                    className="press-target flex w-full items-center text-left"
                    style={{ gap: 12, minHeight: 64, padding: '11px 10px 11px 14px', border: 'none', background: 'transparent', cursor: 'pointer' }}
                  >
                    <span aria-hidden className="flex items-center justify-center" style={{ width: 32, height: 32, flexShrink: 0, borderRadius: R.full, background: look.soft, color: look.color }}>
                      <look.Icon size={17} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline" style={{ gap: 8 }}>
                        <span className="min-w-0 flex-1 truncate" style={{ fontSize: 15.5, fontWeight: 600, letterSpacing: '-0.01em', lineHeight: 1.35, color: C.label }}>
                          {row.title || t('nav.session.untitled')}
                        </span>
                        {row.attention === 'waiting' && row.attentionSince != null
                          ? <WaitAge since={row.attentionSince} />
                          : row.lastActivityAt != null && <span style={{ flexShrink: 0, fontSize: 12.5, color: C.label3 }}>{relTime(row.lastActivityAt)}</span>}
                      </span>
                      <span className={inline ? 'block truncate' : 'line-clamp-2'} style={{ marginTop: 1, fontSize: 13.5, lineHeight: 1.4, color: C.label2 }}>
                        <span style={{ fontWeight: 600, color: look.color }}>{label}</span>
                        {preview && !inline && ` · ${preview}`}
                      </span>
                    </span>
                    <ChevronRight size={16} aria-hidden style={{ flexShrink: 0, color: C.label4 }} />
                  </button>
                  {exec && rowPerms && inline && (
                    // 승인 내용은 제목 글자에 맞춰 들여 쓴다. 여러 개를 고를 때는 그 자리에 고르기 칸이 온다.
                    <div style={{ padding: `0 14px 14px ${showCheck ? 8 : 58}px` }}>
                    <InboxPermissions
                      requests={rowPerms}
                      narrow
                      showCheck={showCheck}
                      selected={selected}
                      resolving={resolving}
                      locked={busy}
                      onToggle={(pid) =>
                        setSelected((cur) => {
                          const next = new Set(cur)
                          if (next.has(pid)) next.delete(pid)
                          else next.add(pid)
                          return next
                        })
                      }
                      onResolve={(pid, decision) => { void resolveOne(exec, pid, decision) }}
                      onOpen={() => openRoom(row)}
                    />
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        )}
        </div>
      </div>
    </div>
  )
}
