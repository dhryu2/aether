// 좁은 칸(<500px)과 모바일 입력창용 모델·강도·권한 요약 칩.
//   안전 규칙: 요약 칩 안에서도 권한 모드 이름은 절대 숨기지 않고 항상 글자로 표시한다.
import { useRef, useState } from 'react'
import { ChevronDown, Shield } from 'lucide-react'
import {
  actions,
  chromeSessionId,
  convoLoading,
  currentEffort,
  currentModel,
  currentModelInfo,
  effectiveEffort,
  modelList,
  paneView,
  supportedEfforts,
  useStore,
} from '../../lib/store'
import { permissionSummary } from '../PermissionPicker'
import { effortDescription } from '../../lib/effortLabels'
import { useDismiss } from '../../lib/hooks'
import { useT } from '../../lib/i18n'
import { C, FONT, R } from '../../design/tokens'
import { ActionPill, PopoverSurface, Skeleton, Spinner } from '../ui'
import type { PermissionMode, SessionEffort } from '../../lib/types'

const PERM_ORDER: readonly PermissionMode[] = ['manual', 'edits', 'auto', 'full']

export function ComposerSummaryChip({ roomId }: { roomId: string }) {
  const store = useStore()
  const s = paneView(store, roomId)
  const t = useT()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useDismiss(ref, () => setOpen(false), open)

  const execId = chromeSessionId(s)
  const sess = s.sessions.find((x) => x.id === execId)
  if (!sess) return null
  const models = modelList(s)
  const modelLabel = currentModel(s)
  const curModel = currentModelInfo(s)
  const efforts = supportedEfforts(s)
  const curEffort = currentEffort(s)
  const shownEffort = effectiveEffort(s)
  const effortDescs = curModel?.supportedEffortDescriptions
  const curPerm = sess.permissionMode
  const permSum = permissionSummary(s, curPerm, t)
  const offeredPerms = new Set<PermissionMode>(s.permissionModes ?? [])
  offeredPerms.add(curPerm)
  const permChoices = PERM_ORDER.filter((m) => offeredPerms.has(m))

  const loading = convoLoading(s) || s.modelsStatus === 'loading'
  const sb = execId ? store.settingBusy[execId] : undefined
  const busy = !!(sb?.permission || sb?.model || sb?.effort)
  const busyLabel = sb?.permission
    ? t('session.permission.updating')
    : sb?.model
      ? t('session.model.updating')
      : sb?.effort
        ? t('session.effort.updating')
        : undefined
  const asleep = s.modelsStatus === 'asleep'
  const failed = s.modelsStatus === 'failed'
  const isFull = permSum.kind === 'all'

  return (
    <div ref={ref} style={{ position: 'relative', flexShrink: 1, minWidth: 0, maxWidth: '100%' }}>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-busy={busy || undefined}
        disabled={busy}
        title={busyLabel ?? t('composer.summary.title')}
        onClick={() => {
          if (loading || busy) return
          setOpen((v) => !v)
        }}
        className="press hit-44 chip-ghost inline-flex items-center"
        style={{
          height: store.isNarrow ? 34 : 30,
          maxWidth: '100%',
          padding: '0 8px 0 10px',
          borderRadius: R.full,
          border: `0.5px solid ${isFull ? C.attnBorder : C.sep}`,
          background: isFull ? C.attnSoft : C.fill,
          gap: 5,
          cursor: busy ? 'progress' : 'pointer',
          opacity: busy ? 0.72 : undefined,
          minWidth: 0,
          overflow: 'hidden',
        }}
      >
        {loading ? (
          <Skeleton width={84} height={11} aria-label={t('session.model.checking')} />
        ) : (
          <span className="inline-flex min-w-0 items-center" style={{ gap: 5, fontSize: 12.5, fontWeight: 500, color: C.label }}>
            {modelLabel && (
              <>
                <span className="truncate" style={{ minWidth: 0, maxWidth: store.isNarrow ? undefined : 76 }}>{modelLabel}</span>
                <span aria-hidden style={{ color: C.label3, flexShrink: 0 }}>·</span>
              </>
            )}
            <span className="inline-flex shrink-0 items-center" style={{ gap: 3, color: isFull ? C.attn : C.label2, fontWeight: isFull ? 600 : 500 }}>
              <Shield size={12} aria-hidden />
              <span>{permSum.label}</span>
            </span>
          </span>
        )}
        {busy ? (
          <Spinner size={12} thickness={2} aria-label={busyLabel} style={{ flexShrink: 0 }} />
        ) : (
          <ChevronDown size={13} style={{ color: C.label3, flexShrink: 0 }} aria-hidden />
        )}
      </button>

      {open && (
        <PopoverSurface
          role="dialog"
          direction="up"
          align="left"
          minWidth={280}
          style={{ maxHeight: 'min(62vh, 420px)', overflowY: 'auto', padding: '10px 10px 12px' }}
        >
          <div className="flex flex-col" style={{ gap: 12 }}>
            {/* 권한 모드 — 안전상 최상단 */}
            <section>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: C.label3, padding: '0 6px 6px' }}>{t('composer.summary.permission')}</div>
              <div className="flex flex-col" style={{ gap: 2 }}>
                {permChoices.map((mode) => {
                  const active = mode === curPerm
                  return (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        if (mode !== curPerm) void actions.setPermissionMode(mode, execId)
                        setOpen(false)
                      }}
                      className="menu-row flex w-full items-center text-left"
                      style={{
                        gap: 8,
                        padding: '8px 10px',
                        minHeight: store.isNarrow ? 44 : 34,
                        borderRadius: R.chip,
                        border: 'none',
                        background: active ? C.tintSoft : 'transparent',
                        cursor: 'pointer',
                      }}
                    >
                      <span className="min-w-0 flex-1">
                        <span style={{ display: 'block', fontSize: 13, fontWeight: 600, color: mode === 'full' ? C.attn : C.label }}>
                          {t(`session.permission.mode.${mode}`)}
                        </span>
                        <span style={{ display: 'block', fontSize: 11, color: C.label3 }}>
                          {t(`session.permission.mode.${mode}Hint`)}
                        </span>
                      </span>
                      {active && <span style={{ fontSize: 12, color: C.tint, fontWeight: 700 }}>✓</span>}
                    </button>
                  )
                })}
              </div>
            </section>

            {/* 추론 강도 */}
            {efforts.length > 0 && (
              <section style={{ borderTop: `0.5px solid ${C.sep}`, paddingTop: 10 }}>
                <div style={{ fontSize: 11.5, fontWeight: 600, color: C.label3, padding: '0 6px 6px' }}>
                  {t('composer.summary.effort')} {shownEffort ? `(${shownEffort})` : ''}
                </div>
                <div className="flex flex-wrap" style={{ gap: 6, padding: '0 4px' }}>
                  {efforts.map((level: SessionEffort) => {
                    const active = curEffort === level
                    return (
                      <button
                        key={level}
                        type="button"
                        title={effortDescription(effortDescs?.[level], s.locale)}
                        onClick={() => {
                          void actions.setEffort(level, execId)
                          setOpen(false)
                        }}
                        className="press"
                        style={{
                          minHeight: store.isNarrow ? 36 : 28,
                          padding: '0 12px',
                          borderRadius: R.full,
                          border: `0.5px solid ${active ? C.tintBorder : C.sep}`,
                          background: active ? C.tintSoft : C.fill,
                          color: active ? C.tint : C.label,
                          fontSize: 12.5,
                          fontWeight: active ? 600 : 500,
                          cursor: 'pointer',
                        }}
                      >
                        {level}
                      </button>
                    )
                  })}
                </div>
              </section>
            )}

            {/* 모델 선택 */}
            <section style={{ borderTop: `0.5px solid ${C.sep}`, paddingTop: 10 }}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: C.label3, padding: '0 6px 6px' }}>{t('composer.summary.model')}</div>
              {asleep ? (
                <div style={{ fontSize: 12, color: C.label2, padding: '4px 6px' }}>{t('session.model.asleepMsg')}</div>
              ) : s.modelsStatus === 'loading' ? (
                <div role="status" className="flex items-center" style={{ gap: 8, fontSize: 12, color: C.label2, padding: '4px 6px' }}>
                  <Spinner size={12} thickness={2} />
                  {t('session.model.checking')}
                </div>
              ) : failed ? (
                <div style={{ padding: '4px 6px' }}>
                  <div style={{ fontSize: 12, color: C.label2 }}>{t('session.model.failedTitle')}</div>
                  <ActionPill
                    tone="outline"
                    style={{ marginTop: 8 }}
                    onClick={() => {
                      if (execId) void actions.fetchModels(execId)
                    }}
                  >
                    {t('session.model.retry')}
                  </ActionPill>
                </div>
              ) : (
                <div className="flex flex-col" style={{ gap: 2 }}>
                  {models.map((m) => {
                    const active = !!curModel && m.value === curModel.value
                    return (
                      <button
                        key={m.value}
                        type="button"
                        onClick={() => {
                          void actions.setModel(m.value, execId)
                          setOpen(false)
                        }}
                        className="menu-row flex w-full items-center text-left"
                        style={{
                          gap: 8,
                          padding: '7px 10px',
                          minHeight: store.isNarrow ? 44 : 34,
                          borderRadius: R.chip,
                          border: 'none',
                          background: active ? C.tintSoft : 'transparent',
                          cursor: 'pointer',
                        }}
                      >
                        <span className="min-w-0 flex-1">
                          <span style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: C.label }}>{m.displayName}</span>
                          <span style={{ display: 'block', fontFamily: FONT.mono, fontSize: 11, color: C.label3 }}>{m.value}</span>
                        </span>
                        {active && <span style={{ fontSize: 12, color: C.tint, fontWeight: 700 }}>✓</span>}
                      </button>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        </PopoverSurface>
      )}
    </div>
  )
}
