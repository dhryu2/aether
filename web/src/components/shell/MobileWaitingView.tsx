// 모바일 상위 화면 '기다림' 탭 — 승인·질문·완료·실패 세션을 한곳에 모아 바로 확인·결정한다.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { actions, useStore } from '../../lib/store'
import { inboxLabel, inboxRows, inlinePermissionOk, liveSelection, plainPreview, resolveInOrder } from '../../lib/activityInbox'
import { executionId } from '../../lib/workspaceRooms'
import { api } from '../../lib/api'
import { useT } from '../../lib/i18n'
import { C, R } from '../../design/tokens'
import { AttentionDot, Button } from '../ui'
import { WaitAge } from '../WaitAge'
import { InboxPermissions } from '../InboxPermissions'
import { ConnectionIndicator } from '../ConnectionIndicator'
import { ChamdingMascot } from '../ChamdingMascot'
import { PullRefreshIndicator } from './PullRefreshIndicator'
import { usePullToRefresh } from './usePullToRefresh'
import { useScrollCollapse } from './useScrollCollapse'
import type { PermissionRequest, WorkspaceRoom } from '../../lib/types'

// 유리 머리 막 높이(안전 영역 + 44). 스크롤 영역 위 여백과 같아야 큰 제목이 막 바로 아래에서 시작한다.
const BAR_H = 'calc(env(safe-area-inset-top) + 44px)'

export function MobileWaitingView() {
  const s = useStore()
  const t = useT()
  const items = s.presenceLive ? inboxRows(s.rooms) : []
  const [perms, setPerms] = useState<Record<string, PermissionRequest[]>>({})
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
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
    setPerms((p) => ({ ...p, [sessionId]: (p[sessionId] ?? []).filter((x) => x.id !== permissionId) }))
    const r = await resolveInOrder([{ sessionId, permissionId }], (sid, pid) => api.resolvePermission(sid, pid, decision))
    setFailed(r.failed)
    void refresh([sessionId])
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
      onConfirm: () => {
        setBusy(true)
        void resolveInOrder(pairs, (sid, pid) => api.resolvePermission(sid, pid, 'allow')).then(async (r) => {
          setSelected(new Set())
          setFailed(r.failed)
          await refresh(pairs.map((x) => x.sessionId))
          setBusy(false)
        })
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
      {/* 스크롤하면 나타나는 유리 머리 막. 큰 제목이 위로 올라가면 같은 제목이 작게 이어서 보인다. */}
      <div className="scroll-glass-bar" aria-hidden style={{ height: BAR_H }} />
      <div
        className="flex items-center justify-end"
        style={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 3, height: BAR_H, padding: 'env(safe-area-inset-top) 16px 0', pointerEvents: 'none' }}
      >
        <span
          aria-hidden
          style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 44, lineHeight: '44px', textAlign: 'center', fontSize: 17, fontWeight: 600, color: C.label, opacity: 'clamp(0, calc((var(--scroll-p, 0) - 0.35) * 1.6), 1)' }}
        >
          {t('nav.mobile.tab.waiting')}
          {items.length > 0 && <span style={{ marginLeft: 6, fontSize: 14, fontWeight: 600, color: C.attn }}>{items.length}</span>}
        </span>
        <span style={{ position: 'relative', pointerEvents: 'auto' }}>
          <ConnectionIndicator state={s.conn} compact />
        </span>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <PullRefreshIndicator state={pull} topOffset={BAR_H} />
        <div ref={setScroller} className="scroll-area flex flex-1 flex-col overflow-y-auto" style={{ padding: `${BAR_H} 14px calc(14px + var(--mobile-tabbar-h))` }}>
        <h1 style={{ flexShrink: 0, fontSize: 27, fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1.2, color: C.label, margin: '4px 2px 14px', opacity: 'clamp(0, calc(1 - var(--scroll-p, 0) * 1.6), 1)' }}>
          {t('nav.mobile.tab.waiting')}
          {items.length > 0 && <span style={{ marginLeft: 8, fontSize: 19, fontWeight: 600, color: C.attn }}>{items.length}</span>}
        </h1>
        {items.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center text-center" style={{ gap: 14, padding: '40px 20px' }}>
            <ChamdingMascot state="success" size={68} interactive playOnMount priority={1} />
            <div style={{ fontSize: 17, fontWeight: 600, color: C.label }}>{t('nav.mobile.waitingEmptyTitle')}</div>
            <div style={{ fontSize: 13.5, color: C.label3, maxWidth: 280, lineHeight: 1.5 }}>{t('nav.mobile.waitingEmptyDesc')}</div>
          </div>
        ) : (
          <div className="flex flex-col" style={{ gap: 10, flexShrink: 0 }}>
            {failed > 0 && (
              <div style={{ padding: '10px 12px', borderRadius: R.field, background: C.delSoft, color: C.del, fontSize: 13 }}>
                {t('nav.inbox.failed', { n: failed })}
              </div>
            )}
            {picked.length > 0 && (
              <div className="flex items-center justify-between" style={{ padding: '8px 12px', borderRadius: R.field, background: C.cell, border: `0.5px solid ${C.sep}` }}>
                <span style={{ fontSize: 13, color: C.label2 }}>{t('nav.inbox.selected', { n: picked.length })}</span>
                <Button tone="primary" height={38} paddingX={14} fontSize={13} disabled={busy} onClick={allowPicked}>
                  {t('nav.inbox.allowPicked', { n: picked.length })}
                </Button>
              </div>
            )}
            {items.map((row) => {
              const exec = executionId(row)
              const rowPerms = exec ? perms[exec] : undefined
              const preview = plainPreview(row.attentionPreview ?? '')
              return (
                <article
                  key={row.id}
                  className="press-host"
                  style={{
                    background: C.cell,
                    border: `0.5px solid ${row.attention === 'waiting' ? C.attnBorder : C.sep}`,
                    borderRadius: 16,
                    padding: 14,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => openRoom(row)}
                    className="press-target flex w-full items-start text-left"
                    style={{ gap: 10, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
                  >
                    <span style={{ marginTop: 6 }}>
                      <AttentionDot
                        attention={row.attention === 'failed' ? 'failed' : row.attention === 'done' ? 'done' : row.attention === 'running' ? 'running' : 'waiting'}
                        size={8}
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between" style={{ gap: 8 }}>
                        <span className="truncate" style={{ fontSize: 15, fontWeight: 600, color: C.label }}>
                          {row.title || t('nav.session.untitled')}
                        </span>
                        {row.attention === 'waiting' && row.attentionSince != null && <WaitAge since={row.attentionSince} />}
                      </span>
                      {inboxLabel(row.attention, row.attentionKind) && (
                        <span
                          style={{
                            display: 'block',
                            marginTop: 2,
                            fontSize: 13,
                            fontWeight: 500,
                            color: row.attention === 'waiting' ? C.attn : row.attention === 'failed' ? C.del : row.attention === 'done' ? C.ok : C.label2,
                          }}
                        >
                          {inboxLabel(row.attention, row.attentionKind)}
                        </span>
                      )}
                      {preview && !rowPerms?.length && (
                        <span style={{ display: 'block', marginTop: 4, fontSize: 13, color: C.label2, lineHeight: 1.45 }}>{preview}</span>
                      )}
                    </span>
                  </button>
                  {exec && rowPerms && rowPerms.length > 0 && (
                    <InboxPermissions
                      requests={rowPerms}
                      narrow
                      showCheck={showCheck}
                      selected={selected}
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
