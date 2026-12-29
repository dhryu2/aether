// 설정 > 서버의 「서버 정보」와 「AI 서비스」 칸.
// AI 서비스 상태는 provider가 알려 준 중립 이유 낱말만 문구로 바꿔 보여 준다(provider 이름으로 나누지 않는다).
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { BackgroundModelSetting, CredentialState, ModelInfo, NetworkPolicyResponse, ProviderAvailability, ProviderInfo, ServerInfoResponse, ServerTerminalStatusResponse, UpdateStatusResponse } from '@shared/http'
import { api } from '../../lib/api'
import { useDismiss } from '../../lib/hooks'
import { useT } from '../../lib/i18n'
import { actions, getState, useStore } from '../../lib/store'
import { safeHttpUrl } from '../../lib/updateNotice'
import { errMsg } from '../../lib/errors'
import { Button, Collapse, PopoverSurface, Spinner, Switch } from '../ui'
import { Check, ChevronRight, ChevronsUpDown, ExternalLink } from 'lucide-react'
import { C } from '../../design/tokens'
import { Group, GroupNote, GroupTitle, LoadFailed, Sep, SkeletonRows, StackRow, TextRow, ValueRow } from './parts'
import { rowMin, useNarrow } from './settingsLayout'
import { ProviderCredentialPanel } from './ProviderCredentialPanel'
import { CustomAcpPanel } from './CustomAcpPanel'
import { OtherServersSection } from './OtherServersSection'

type Loaded<T> = T | 'loading' | 'failed'

export function ServerInfoSection({ hideTitle }: { hideTitle?: boolean }) {
  const t = useT()
  const [info, setInfo] = useState<Loaded<ServerInfoResponse>>('loading')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let alive = true
    api.systemInfo().then((r) => alive && setInfo(r), () => alive && setInfo('failed'))
    return () => { alive = false }
  }, [attempt])
  // 새 버전 확인은 덤이다. 꺼져 있거나 실패하면 줄을 만들지 않는다.
  const [update, setUpdate] = useState<UpdateStatusResponse | null>(null)
  useEffect(() => {
    let alive = true
    api.systemUpdate().then((r) => alive && setUpdate(r), () => undefined)
    return () => { alive = false }
  }, [])
  const narrow = useNarrow()
  const [checking, setChecking] = useState(false)
  const [preparingInstall, setPreparingInstall] = useState(false)
  // 다른 탭에서 시작했거나 새로 고친 경우: 이미 진행 중이면 진행 화면을 자동으로 연다.
  useEffect(() => {
    const ph = update?.install?.phase
    if (update && (ph === 'waiting_idle' || ph === 'checking' || ph === 'downloading' || ph === 'installing') && !getState().updateProgress) {
      actions.openUpdateProgress({ fromVersion: update.current, targetVersion: update.install && 'version' in update.install ? update.install.version : undefined, pageUrl: update.pageUrl, waiting: ph === 'waiting_idle' })
    }
  }, [update])
  const installable = !!update?.canInstall && update.available && !!update.latest
  const link = update?.available && !installable ? safeHttpUrl(update.pageUrl) : null
  const checkNow = async () => {
    setChecking(true)
    try { setUpdate(await api.checkUpdateNow()) } catch (e) { actions.showError(errMsg(e)) } finally { setChecking(false) }
  }
  const requestInstall = async () => {
    if (!update?.latest || preparingInstall) return
    const version = update.latest
    setPreparingInstall(true)
    let running = update.runningSessions
    try {
      // 작업 수는 서버가 센 값을 지금 다시 읽는다. 못 읽으면 화면이 가진 값을 쓴다.
      running = (await api.systemUpdate().catch(() => update)).runningSessions
    } finally {
      setPreparingInstall(false)
    }
    const install = async (whenIdle: boolean) => {
      try {
        await api.installUpdate(version, whenIdle || undefined)
        actions.openUpdateProgress({ fromVersion: update.current, targetVersion: version, pageUrl: update.pageUrl, waiting: whenIdle })
      } catch (e) {
        // 그 사이 새 버전이 나왔을 수 있다 — 표시를 서버 값으로 다시 맞춘다.
        api.systemUpdate().then(setUpdate, () => undefined)
        throw e
      }
    }
    actions.showConfirm({
      tone: 'neutral',
      title: t('update.confirm.title', { version }),
      message: (running > 0 ? t('update.confirm.running', { n: running }) + '\n' : '') + t('update.confirm.body'),
      confirmLabel: t(running > 0 ? 'update.confirm.whenIdle' : 'update.confirm.action'),
      onConfirm: () => install(running > 0),
      secondary: running > 0 ? { label: t('update.confirm.now'), onClick: () => install(false) } : undefined,
    })
  }
  const rowButton = (label: string, onClick: () => void, opts: { primary?: boolean; disabled?: boolean; busy?: boolean } = {}) => (
    <Button type="button" tone={opts.primary ? 'primary' : 'gray'} height={narrow ? 44 : 32} paddingX={14} fontSize={14} disabled={opts.disabled} busy={opts.busy} onClick={onClick}>{label}</Button>
  )
  return (
    <section>
      {!hideTitle && <GroupTitle>{t('settings.info.title')}</GroupTitle>}
      {info === 'loading' ? (
        <SkeletonRows count={5} />
      ) : info === 'failed' ? (
        <LoadFailed text={t('settings.info.failed')} retryLabel={t('settings.devices.retry')} onRetry={() => { setInfo('loading'); setAttempt((n) => n + 1) }} />
      ) : (
        <Group>
          <ValueRow label={t('settings.info.version')} value={info.version} copy={info.version} />
          {update?.enabled && (
            <>
              <Sep />
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: rowMin(narrow), padding: '4px 16px' }}>
                <span style={{ flex: 1, minWidth: 0, fontSize: 15, color: C.label }}>{t('update.row.new')}</span>
                <span style={{ fontSize: 15, color: C.label2 }}>{update.available ? update.latest : update.latest ? t('update.row.latest') : t('update.row.unknown')}</span>
                {installable
                  ? rowButton(t('update.row.install'), () => void requestInstall(), { primary: true, busy: preparingInstall })
                  : !update.available && rowButton(t('update.row.checkNow'), () => void checkNow(), { busy: checking })}
              </div>
              {link && (
                <>
                  <Sep />
                  <StackRow label={t('update.row.download')} value={<a href={link} target="_blank" rel="noopener noreferrer" style={{ color: C.tint }}>{link}</a>} />
                </>
              )}
            </>
          )}
          <Sep />
          <ValueRow label={t('settings.info.port')} value={info.port} copy={info.port} />
          <Sep />
          <ValueRow label={t('settings.info.authMode')} value={t(`settings.info.auth.${info.authMode}`)} copy={t(`settings.info.auth.${info.authMode}`)} />
          <Sep />
          <StackRow label={t('settings.info.dataDir')} value={info.dataDir} copy={info.dataDir} />
          <Sep />
          <StackRow label={t('settings.info.projectRoot')} value={info.projectRoot} copy={info.projectRoot} />
          {info.allowedRoots && info.allowedRoots.length > 0 && (
            <>
              <Sep />
              <StackRow label={t('settings.info.allowedRoots')} value={info.allowedRoots.map((r) => <div key={r}>{r}</div>)} copy={info.allowedRoots.join('\n')} />
            </>
          )}
        </Group>
      )}
      {link && info !== 'loading' && info !== 'failed' && <GroupNote>{t('update.row.note')}</GroupNote>}
      {update?.rolledBackVersion && info !== 'loading' && info !== 'failed' && <GroupNote>{t('update.row.rolledBack')}</GroupNote>}
      {info !== 'loading' && info !== 'failed' && safeHttpUrl(info.termsUrl) && (
        <div style={{ marginTop: 16 }}>
          <Group>
            <TextRow onClick={() => window.open(safeHttpUrl(info.termsUrl)!, '_blank', 'noopener,noreferrer')}>
              {t('setup.terms.title')}
              <ExternalLink size={16} aria-hidden color={C.label3} />
            </TextRow>
          </Group>
        </div>
      )}
      <ServerTerminalGroup />
      <TrustGroup />
      <OtherServersSection />
    </section>
  )
}

/** 서버 컴퓨터의 단일 OS 셸 진입점. 실행 중 여부와 원격 허용 여부를 함께 보여 준다. */
function ServerTerminalGroup() {
  const t = useT()
  const narrow = useNarrow()
  const authRev = useStore().providerAuthRev
  const [status, setStatus] = useState<ServerTerminalStatusResponse | null>(null)
  useEffect(() => {
    let alive = true
    api.serverTerminalStatus().then((r) => alive && setStatus(r), () => undefined)
    return () => { alive = false }
  }, [authRev])
  if (!status) return null
  return (
    <div style={{ marginTop: 24 }}>
      <GroupTitle>{t('settings.serverTerminal.title')}</GroupTitle>
      <Group>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: rowMin(narrow), padding: '4px 16px' }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: 15, color: C.label }}>{t('settings.serverTerminal.title')}</span>
          {status.running && (
            <span style={{ fontSize: 13.5, color: C.ok, fontWeight: 500 }}>{t('settings.serverTerminal.running')}</span>
          )}
          {!status.allowed && (
            <span style={{ fontSize: 13.5, color: C.label2 }}>{t('settings.serverTerminal.remoteDisabled')}</span>
          )}
          <Button
            type="button"
            tone="gray"
            height={narrow ? 44 : 32}
            paddingX={14}
            fontSize={14}
            disabled={!status.allowed}
            onClick={() => actions.openServerTerminal()}
          >
            {t(status.running ? 'settings.serverTerminal.reopen' : 'settings.serverTerminal.open')}
          </Button>
        </div>
      </Group>
      <GroupNote>{t('settings.serverTerminal.note')}</GroupNote>
    </div>
  )
}

/** 지금 설정에서 서버가 밖으로 연결하는 것. 여기 적은 것이 전부라고 단정하지 않는다. */
function TrustGroup() {
  const t = useT()
  const [policy, setPolicy] = useState<Loaded<NetworkPolicyResponse>>('loading')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let alive = true
    api.networkPolicy().then((r) => alive && setPolicy(r), () => alive && setPolicy('failed'))
    return () => { alive = false }
  }, [attempt])
  const onOff = (on: boolean) => t(on ? 'settings.trust.on' : 'settings.trust.off')
  const channels = typeof policy === 'string' ? '' : [policy.externalNotify.webhook && t('settings.channels.webhook'), policy.externalNotify.ntfy && t('settings.channels.ntfy')].filter(Boolean).join(', ')
  return (
    <div style={{ marginTop: 24 }}>
      <GroupTitle>{t('settings.trust.title')}</GroupTitle>
      {policy === 'loading' ? (
        <SkeletonRows count={6} />
      ) : policy === 'failed' ? (
        <LoadFailed text={t('settings.trust.failed')} retryLabel={t('settings.devices.retry')} onRetry={() => { setPolicy('loading'); setAttempt((n) => n + 1) }} />
      ) : (
        <>
          <Group>
            <ValueRow label={t('settings.trust.telemetry')} value={t('settings.trust.notSent')} />
            <Sep />
            <ValueRow label={t('settings.trust.updateCheck')} value={policy.updateCheck.enabled ? (policy.updateCheck.host ?? onOff(true)) : onOff(false)} />
            <Sep />
            <ValueRow label={t('settings.trust.webPush')} value={onOff(policy.webPush.enabled)} />
            <Sep />
            <ValueRow label={t('settings.channels.title')} value={channels ? `${channels} · ${t(policy.externalNotify.includeBody ? 'settings.trust.withBody' : 'settings.trust.noBody')}` : onOff(false)} />
            <Sep />
            <ValueRow label={t('settings.trust.remote')} value={policy.remoteAccess.unknown ? t('settings.trust.unknown') : onOff(policy.remoteAccess.tailscale)} />
            {!!policy.remoteServers?.count && (
              <>
                <Sep />
                <StackRow label={t('settings.servers.title')} value={policy.remoteServers.hosts.join(', ')} />
              </>
            )}
            <Sep />
            <StackRow label={t('settings.llm.title')} value={<span style={{ fontFamily: 'var(--font-sans)' }}>{policy.providers.join(', ')}</span>} />
          </Group>
          <GroupNote>{t('settings.trust.note')}</GroupNote>
        </>
      )}
    </div>
  )
}

/** 검색 결과 요약 스위치. 불러오는 동안과 실패(검색이 꺼진 서버는 404) 때는 비활성이고, 저장은 서버 응답 뒤에 화면에 반영한다. */
function SearchSummaryRow() {
  const t = useT()
  const narrow = useNarrow()
  const [enabled, setEnabled] = useState<boolean | undefined>(undefined) // undefined=불러오는 중이거나 실패
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let alive = true
    api.getSearchSummary().then((r) => alive && setEnabled(r.enabled), () => {})
    return () => { alive = false }
  }, [])
  const usable = enabled !== undefined && !saving
  const toggle = async () => {
    if (!usable) return
    setSaving(true)
    try {
      const r = await api.putSearchSummary(!enabled)
      setEnabled(r.enabled)
    } catch (e) {
      actions.showError(errMsg(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div style={{ marginTop: 24 }}>
      <Group>
        <label style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: rowMin(narrow), padding: '0 16px', cursor: usable ? 'pointer' : 'default' }}>
          <span aria-hidden style={{ flex: 1, minWidth: 0, fontSize: 15, color: C.label }}>{t('settings.searchSummary.title')}</span>
          {saving && <Spinner size={14} thickness={2} style={{ flexShrink: 0 }} />}
          <Switch
            className={narrow ? 'hit-44' : undefined}
            on={!!enabled}
            disabled={!usable}
            label={t('settings.searchSummary.title')}
            onChange={() => void toggle()}
          />
        </label>
      </Group>
      <GroupNote>{t('settings.searchSummary.note')}</GroupNote>
    </div>
  )
}

/** 세션 제목 자동 요약 스위치. 불러오는 동안과 실패 때는 비활성이고, 저장은 서버 응답 뒤에 화면에 반영한다. */
function TitleSummaryRow() {
  const t = useT()
  const narrow = useNarrow()
  const [enabled, setEnabled] = useState<boolean | undefined>(undefined) // undefined=불러오는 중이거나 실패
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let alive = true
    api.getTitleSummary().then((r) => alive && setEnabled(r.enabled), () => {})
    return () => { alive = false }
  }, [])
  const usable = enabled !== undefined && !saving
  const toggle = async () => {
    if (!usable) return
    setSaving(true)
    try {
      const r = await api.putTitleSummary(!enabled)
      setEnabled(r.enabled)
    } catch (e) {
      actions.showError(errMsg(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div style={{ marginTop: 24 }}>
      <Group>
        <label style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: rowMin(narrow), padding: '0 16px', cursor: usable ? 'pointer' : 'default' }}>
          <span aria-hidden style={{ flex: 1, minWidth: 0, fontSize: 15, color: C.label }}>{t('settings.titleSummary.title')}</span>
          {saving && <Spinner size={14} thickness={2} style={{ flexShrink: 0 }} />}
          <Switch
            className={narrow ? 'hit-44' : undefined}
            on={!!enabled}
            disabled={!usable}
            label={t('settings.titleSummary.title')}
            onChange={() => void toggle()}
          />
        </label>
      </Group>
      <GroupNote>{t('settings.titleSummary.note')}</GroupNote>
    </div>
  )
}

/** 설정 묶음 안에서 위로 펼쳐지는 선택 줄. Group의 overflow:hidden에 잘리지 않게 바깥 면에 놓는다. */
function SettingSelectRow({
  label,
  options,
  value,
  emptyNote,
  disabled,
  onChange,
}: {
  label: string
  options: { value: string; label: string; sub?: string; disabled?: boolean }[]
  value: string
  emptyNote?: string
  disabled?: boolean
  onChange: (next: string) => void
}) {
  const narrow = useNarrow()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  useDismiss(wrapRef, () => setOpen(false), open)
  const picked = options.find((o) => o.value === value) ?? options[0]

  useEffect(() => {
    if (!open) return
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
  }, [open])

  function close() {
    setOpen(false)
    triggerRef.current?.focus()
  }

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (!open) return
    if (e.key === 'Escape') {
      e.stopPropagation()
      close()
      return
    }
    if (e.key === 'Tab') {
      setOpen(false)
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]:not([disabled])') ?? [])]
    if (items.length === 0) return
    const at = items.indexOf(document.activeElement as HTMLElement)
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }

  return (
    <div ref={wrapRef} onKeyDown={onKey} style={{ position: 'relative' }}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => !disabled && setOpen((o) => !o)}
        className="press-row"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          width: '100%',
          minHeight: rowMin(narrow),
          padding: '0 16px',
          border: 'none',
          borderRadius: 12,
          background: 'transparent',
          cursor: disabled ? 'default' : 'pointer',
          textAlign: 'left',
          font: 'inherit',
          fontSize: 15,
          color: C.label,
          opacity: disabled ? 0.5 : 1,
        }}
      >
        <span style={{ flexShrink: 0 }}>{label}</span>
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'right', color: picked?.sub ? C.attn : C.label2 }}>
          {picked?.label ?? ''}
        </span>
        <ChevronsUpDown aria-hidden size={14} style={{ flexShrink: 0, color: C.label3 }} />
      </button>
      {open && (
        <PopoverSurface
          direction="up"
          align="right"
          style={{ width: narrow ? '100%' : 300, maxWidth: '100%', maxHeight: 280, overflowY: 'auto' }}
        >
          <div ref={listRef} role="listbox" aria-label={label}>
            {options.map((o) => {
              const on = o.value === (picked?.value ?? '')
              return (
                <button
                  key={o.value}
                  type="button"
                  role="option"
                  aria-selected={on}
                  disabled={o.disabled}
                  onClick={() => {
                    if (o.disabled) return
                    onChange(o.value)
                    close()
                  }}
                  className="press-row"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    width: '100%',
                    minHeight: narrow ? rowMin(narrow) : 40,
                    padding: '0 16px',
                    border: 'none',
                    background: 'transparent',
                    cursor: o.disabled ? 'default' : 'pointer',
                    textAlign: 'left',
                    font: 'inherit',
                    fontSize: 15,
                    color: o.disabled ? C.label3 : C.label,
                  }}
                >
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.label}</span>
                  {o.sub && <span style={{ flexShrink: 0, fontSize: 13, color: C.label3 }}>{o.sub}</span>}
                  {on && (
                    <span aria-hidden style={{ color: C.tint, display: 'inline-flex', flexShrink: 0 }}>
                      <Check size={16} />
                    </span>
                  )}
                </button>
              )
            })}
          </div>
          {emptyNote && (
            <p style={{ fontSize: 13, color: C.label2, lineHeight: 1.45, margin: 0, padding: '4px 16px 12px' }}>{emptyNote}</p>
          )}
        </PopoverSurface>
      )}
    </div>
  )
}

/**
 * 배경 요약(검색 결과 요약·세션 제목 요약) 서비스·모델 선택.
 * 쓸 수 있는 AI 서비스가 둘 이상일 때만 보인다. 이미 다른 서비스를 골라 둔 상태라면 서비스가 내려가도
 * 원래 값으로 되돌릴 수 있게 숨기지 않는다.
 */
function BackgroundModelRow({
  providers,
  availability,
}: {
  providers: readonly ProviderInfo[]
  availability: Loaded<Record<string, ProviderAvailability>>
}) {
  const t = useT()
  const [cfg, setCfg] = useState<BackgroundModelSetting | undefined>(undefined)
  // 어느 서비스의 목록인지 함께 둔다. 서비스를 바꾸면 이전 목록은 바로 쓰지 않는다.
  const [fetched, setFetched] = useState<{ provider: string; models: ModelInfo[] | 'failed' } | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let alive = true
    api.getBackgroundModel().then((r) => alive && setCfg(r), () => {})
    return () => { alive = false }
  }, [])

  const selectedProvider = cfg?.provider ?? null
  useEffect(() => {
    if (!selectedProvider) return
    let alive = true
    api.backgroundModelChoices(selectedProvider).then(
      (r) => alive && setFetched({ provider: selectedProvider, models: r.models }),
      () => alive && setFetched({ provider: selectedProvider, models: 'failed' }),
    )
    return () => { alive = false }
  }, [selectedProvider])

  if (!cfg) return null
  const choices = fetched && fetched.provider === selectedProvider ? fetched.models : 'loading'
  const models = Array.isArray(choices) ? choices : []
  const readyMap = availability !== 'loading' && availability !== 'failed' ? availability : undefined
  const availableCount = readyMap ? providers.filter((p) => readyMap[p.id]?.available).length : 0
  if (!selectedProvider && availableCount < 2) return null

  const providerOptions: { value: string; label: string; sub?: string; disabled?: boolean }[] = [
    { value: '', label: t('settings.backgroundModel.sameAsSession') },
    ...providers
      .filter((p) => readyMap?.[p.id]?.available || p.id === selectedProvider)
      .map((p) => {
        const a = readyMap?.[p.id]
        const bad = a && !a.available ? a : undefined
        const sub = bad
          ? bad.requires
            ? t('session.newSession.providerUnavailable.requires', { requires: bad.requires })
            : t(`session.newSession.providerUnavailable.${bad.reason}`)
          : undefined
        return { value: p.id, label: p.displayName, sub }
      }),
  ]
  if (selectedProvider && !providerOptions.some((o) => o.value === selectedProvider)) {
    providerOptions.push({ value: selectedProvider, label: selectedProvider })
  }

  const modelOptions: { value: string; label: string }[] = [
    { value: '', label: t('settings.backgroundModel.autoModel') },
    ...models.map((m) => ({ value: m.value, label: m.displayName || m.value })),
  ]
  if (cfg.model && !modelOptions.some((o) => o.value === cfg.model)) {
    modelOptions.push({ value: cfg.model, label: cfg.model })
  }

  const save = (next: BackgroundModelSetting) => {
    if (saving) return
    setSaving(true)
    api.putBackgroundModel(next)
      .then((saved) => setCfg(saved), (e) => actions.showError(errMsg(e)))
      .finally(() => setSaving(false))
  }

  return (
    <div style={{ marginTop: 24 }}>
      <div style={{ background: C.cell, borderRadius: 12 }}>
        <SettingSelectRow
          label={t('settings.backgroundModel.provider')}
          options={providerOptions}
          value={selectedProvider ?? ''}
          disabled={saving}
          onChange={(next) => save({ provider: next || null, model: null })}
        />
        {selectedProvider && (
          <>
            <Sep />
            <SettingSelectRow
              label={t('settings.backgroundModel.model')}
              options={modelOptions}
              value={cfg.model ?? ''}
              emptyNote={Array.isArray(choices) && choices.length === 0 ? t('settings.backgroundModel.emptyModels') : undefined}
              disabled={saving}
              onChange={(next) => save({ provider: selectedProvider, model: next || null })}
            />
          </>
        )}
      </div>
      {saving && <Spinner size={14} thickness={2} style={{ margin: '8px 16px 0' }} />}
      {selectedProvider && choices === 'loading' && <GroupNote>{t('brain.loading')}</GroupNote>}
      {selectedProvider && choices === 'failed' && <p role="alert" style={{ fontSize: 13, color: C.del, margin: '8px 0 0', padding: '0 16px' }}>{t('settings.backgroundModel.modelsFailed')}</p>}
      <GroupNote>
        {selectedProvider ? `${t('settings.backgroundModel.noteDefault')} ${t('settings.backgroundModel.noteCustom')}` : t('settings.backgroundModel.noteDefault')}
      </GroupNote>
    </div>
  )
}

export function LlmSection({ hideTitle }: { hideTitle?: boolean }) {
  const narrow = useNarrow()
  const t = useT()
  const st = useStore()
  const providers = st.providers ?? []
  const authRev = st.providerAuthRev
  const [availability, setAvailability] = useState<Loaded<Record<string, ProviderAvailability>>>('loading')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let alive = true
    const fresh = authRev > 0 || attempt > 0
    api.providerAvailability(fresh).then((r) => alive && setAvailability(r.availability), () => alive && setAvailability('failed'))
    return () => { alive = false }
  }, [attempt, authRev])
  // 인증 방식을 고르는 서비스만 응답에 있다. 못 받으면 선택 줄만 없다.
  const [creds, setCreds] = useState<Record<string, CredentialState>>({})
  useEffect(() => {
    let alive = true
    api.providerCredentials().then((r) => alive && setCreds(r.credentials), () => {})
    return () => { alive = false }
  }, [])
  const [open, setOpen] = useState<string | null>(null) // 펼친 서비스 줄
  if (providers.length === 0) return null
  return (
    <section>
      {!hideTitle && <GroupTitle>{t('settings.llm.title')}</GroupTitle>}
      {availability === 'failed' ? (
        <LoadFailed text={t('settings.llm.failed')} retryLabel={t('settings.devices.retry')} onRetry={() => { setAvailability('loading'); setAttempt((n) => n + 1) }} />
      ) : (
        <Group>
          {providers.map((p, i) => {
            const a = availability === 'loading' ? undefined : availability[p.id]
            const bad = a && !a.available ? a : undefined
            const text = !a
              ? t('settings.llm.checking')
              : bad
                ? bad.requires
                  ? t('session.newSession.providerUnavailable.requires', { requires: bad.requires })
                  : t(`session.newSession.providerUnavailable.${bad.reason}`)
                : t('settings.llm.ready')
            // 인증 방식을 둘 이상 답한 서비스만 줄을 눌러 펼친다.
            const cred = (creds[p.id]?.modes.length ?? 0) >= 2 ? creds[p.id] : undefined
            const loggedOut = bad?.reason === 'logged_out'
            const openLoginTerminal = () => actions.openServerTerminal({ providerId: p.id, providerName: p.displayName, loginCommand: p.loginCommand })
            return (
              <div key={p.id}>
                {i > 0 && <Sep />}
                {cred ? (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: rowMin(narrow), padding: '0 16px' }}>
                      <button
                        type="button"
                        className="press-row"
                        aria-expanded={open === p.id}
                        aria-controls={`cred-${p.id}`}
                        onClick={() => setOpen((o) => (o === p.id ? null : p.id))}
                        style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0, minHeight: rowMin(narrow), padding: 0, border: 'none', background: 'transparent', cursor: 'pointer', textAlign: 'left', font: 'inherit', fontSize: 15, color: C.label }}
                      >
                        <span style={{ flex: 1, minWidth: 0 }}>{p.displayName}</span>
                        <span style={{ flexShrink: 0, color: C.label2 }}>
                          {t(cred.current === 'api_key' ? 'settings.cred.apiKey' : 'settings.cred.subscription')} · <span style={{ color: bad ? C.attn : undefined }}>{text}</span>
                        </span>
                        <ChevronRight size={16} aria-hidden className="chev-rot" data-open={open === p.id ? '1' : undefined} style={{ flexShrink: 0, color: C.label3 }} />
                      </button>
                      {loggedOut && (
                        <Button type="button" tone="gray" height={narrow ? 36 : 28} paddingX={10} fontSize={13} onClick={openLoginTerminal}>
                          {t('settings.llm.openTerminal')}
                        </Button>
                      )}
                    </div>
                    <Collapse open={open === p.id} id={`cred-${p.id}`}>
                      <ProviderCredentialPanel
                        providerId={p.id}
                        name={p.displayName}
                        state={cred}
                        onChange={(next) => {
                          setCreds((c) => ({ ...c, [p.id]: next }))
                          // 방식이 바뀌면 사용 가능 여부도 달라진다(키 없음 등).
                          setAvailability('loading')
                          setAttempt((n) => n + 1)
                        }}
                      />
                    </Collapse>
                  </>
                ) : loggedOut ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: rowMin(narrow), padding: '4px 16px' }}>
                    <span style={{ flex: 1, minWidth: 0, fontSize: 15, color: C.label }}>{p.displayName}</span>
                    <span style={{ flexShrink: 0, fontSize: 15, color: C.attn }}>{text}</span>
                    <Button type="button" tone="gray" height={narrow ? 36 : 28} paddingX={10} fontSize={13} onClick={openLoginTerminal}>
                      {t('settings.llm.openTerminal')}
                    </Button>
                  </div>
                ) : (
                  <ValueRow label={p.displayName} value={text} color={bad ? C.attn : undefined} />
                )}
              </div>
            )
          })}
        </Group>
      )}
      {availability !== 'failed' && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
          <Button
            type="button"
            tone="gray"
            height={narrow ? 38 : 30}
            paddingX={12}
            fontSize={13}
            busy={availability === 'loading'}
            onClick={() => { setAvailability('loading'); setAttempt((n) => n + 1) }}
          >
            {t('settings.llm.recheck')}
          </Button>
        </div>
      )}
      <CustomAcpPanel onChanged={() => setAttempt((n) => n + 1)} />
      <SearchSummaryRow />
      <TitleSummaryRow />
      <BackgroundModelRow providers={providers} availability={availability} />
    </section>
  )
}
