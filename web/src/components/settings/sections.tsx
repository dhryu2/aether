// 설정의 묶음 중 사용량을 뺀 것들. 사용량은 SessionStatus가 그린다.
import { useEffect, useRef, useState } from 'react'
import { Power } from 'lucide-react'
import { actions, useStore } from '../../lib/store'
import { TRANSCRIPT_VIEWS } from '../../lib/transcriptView'
import { THEME_PREFS, setTheme, useThemePref } from '../../lib/theme'
import { api } from '../../lib/api'
import { errMsg } from '../../lib/errors'
import { t, useT, LOCALES, LOCALE_LABELS } from '../../lib/i18n'
import { C, R } from '../../design/tokens'
import { Button, SegmentedControl, Spinner, Switch } from '../ui'
import { promptPwaInstall, usePwaInstall } from '../../lib/pwaInstall'
import type { AutoResumeSettings } from '@shared/http'
import { Group, GroupNote, GroupTitle, Sep, TextRow } from './parts'
import { rowMin, useNarrow } from './settingsLayout'
import { NotifyChannelsPanel } from './NotifyChannelsPanel'

function hardRefresh() {
  const done = () => location.reload()
  if ('caches' in window) {
    caches.keys().then((ks) => Promise.all(ks.map((k) => caches.delete(k)))).then(done, done)
  } else {
    done()
  }
}

function requestRestart() {
  actions.showConfirm({
    tone: 'danger',
    icon: Power,
    title: t('settings.restart.confirmTitle'),
    message: t('settings.restart.confirmMsg'),
    confirmLabel: t('common.restart'),
    onConfirm: async () => {
      try {
        await api.restartServer()
        actions.closeSettings()
        actions.showNotice({ icon: Power, title: t('settings.restart.requestedTitle'), message: t('settings.restart.requestedMsg') })
      } catch (e) {
        actions.showError(`${t('settings.restart.failTitle')}: ${errMsg(e)}`)
      }
    },
  })
}

function Name({ children }: { children: string }) {
  return <span style={{ flex: 1, minWidth: 0, fontSize: 15, color: C.label }}>{children}</span>
}

/**
 * 쉬는 세션 잠재우기 대기 시간. 불러오지 못하면(옛 서버: 404) 비활성이고, 저장하는 동안도 비활성이다.
 * 저장은 서버 응답을 받은 뒤에 화면 값을 바꾸고, 실패하면 오류만 띄운다.
 */
function IdleSleepRow() {
  const t = useT()
  const narrow = useNarrow()
  const [cfg, setCfg] = useState<{ minutes: number; choices: number[] } | undefined>(undefined) // undefined=불러오는 중이거나 실패
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let alive = true
    api.getIdleSleep().then((v) => alive && setCfg(v), () => alive && setFailed(true))
    return () => { alive = false }
  }, [])
  const save = (next: string) => {
    if (!cfg || saving) return // 키보드로 들어와도 불러오기 전과 저장 중에는 보내지 않는다
    setSaving(true)
    api.putIdleSleep(Number(next)).then(setCfg, (e) => actions.showError(errMsg(e))).finally(() => setSaving(false))
  }
  const pad = narrow ? '0 12px' : '0 10px'
  return (
    <div style={{ marginTop: 24 }}>
      <Group>
        <div
          style={{
            display: 'flex',
            flexDirection: narrow ? 'column' : 'row',
            alignItems: narrow ? 'stretch' : 'center',
            gap: narrow ? 8 : 12,
            minHeight: narrow ? undefined : 44,
            padding: narrow ? '10px 16px' : '0 16px',
            opacity: cfg && !saving ? 1 : 0.5,
          }}
          inert={!cfg || saving}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: narrow ? undefined : 1, minWidth: 0 }}>
            <Name>{t('settings.idleSleep.title')}</Name>
            {saving && <Spinner size={14} thickness={2} style={{ flexShrink: 0 }} />}
          </div>
          <SegmentedControl
            size="compact"
            fullWidth={narrow}
            items={[15, 30, 60, 0].map((m) => ({ value: String(m), label: m === 0 ? t('settings.idleSleep.off') : t('settings.idleSleep.minutes', { n: m }) }))}
            value={String(cfg?.minutes ?? '')}
            onChange={save}
            itemPadding={pad}
            itemHeight={narrow ? 34 : 28}
            itemMinWidth={narrow ? 44 : undefined}
          />
        </div>
      </Group>
      <GroupNote>{t(failed ? 'settings.idleSleep.unavailable' : 'settings.idleSleep.note')}</GroupNote>
    </div>
  )
}

export function GeneralSection({ hideTitle }: { hideTitle?: boolean }) {
  const s = useStore()
  const t = useT()
  const theme = useThemePref()
  const narrow = useNarrow()
  const pad = narrow ? '0 12px' : '0 10px'
  const itemHeight = narrow ? 34 : 28
  return (
    <section>
      {!hideTitle && <GroupTitle>{t('settings.section.general')}</GroupTitle>}
      <Group>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: rowMin(narrow), padding: '0 16px' }}>
          <Name>{t('settings.language.title')}</Name>
          <SegmentedControl
            size="compact"
            items={LOCALES.map((loc) => ({ value: loc, label: LOCALE_LABELS[loc] }))}
            value={s.locale}
            onChange={actions.setLocale}
            itemPadding={pad}
            itemHeight={itemHeight}
            itemMinWidth={narrow ? 44 : undefined}
            style={{ flexShrink: 0 }}
          />
        </div>
        <Sep />
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: rowMin(narrow), padding: '0 16px' }}>
          <Name>{t('settings.theme.title')}</Name>
          <SegmentedControl
            size="compact"
            items={THEME_PREFS.map((v) => ({ value: v, label: t(`settings.theme.${v}`) }))}
            value={theme}
            onChange={setTheme}
            itemPadding={pad}
            itemHeight={itemHeight}
            itemMinWidth={narrow ? 44 : undefined}
            style={{ flexShrink: 0 }}
          />
        </div>
        <Sep />
        <label style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: rowMin(narrow), padding: '0 16px', cursor: 'pointer' }}>
          <span aria-hidden style={{ flex: 1, minWidth: 0, fontSize: 15, color: C.label }}>{t('settings.limitWarning.title')}</span>
          <Switch
            className={narrow ? 'hit-44' : undefined}
            on={s.limitWarning}
            label={t('settings.limitWarning.title')}
            onChange={() => actions.setLimitWarning(!s.limitWarning)}
          />
        </label>
        <Sep />
        <div
          style={{
            display: 'flex',
            flexDirection: narrow ? 'column' : 'row',
            alignItems: narrow ? 'stretch' : 'center',
            gap: narrow ? 8 : 12,
            minHeight: narrow ? undefined : 44,
            padding: narrow ? '10px 16px' : '0 16px',
          }}
        >
          <Name>{t('settings.view.title')}</Name>
          <SegmentedControl
            size="compact"
            fullWidth={narrow}
            items={TRANSCRIPT_VIEWS.map((v) => ({ value: v, label: t(`session.view.${v}`) }))}
            value={s.transcriptView}
            onChange={actions.setTranscriptView}
            itemPadding={pad}
            itemHeight={itemHeight}
            itemMinWidth={narrow ? 44 : undefined}
          />
        </div>
      </Group>
      <GroupNote>{t('settings.view.note')}</GroupNote>
      <IdleSleepRow />
      <AppInstallRow />
      <div style={{ marginTop: 24 }}>
        <Group>
          <TextRow onClick={() => { actions.closeSettings(); actions.openShortcuts('guide') }}>
            {t('settings.guide.title')}
          </TextRow>
        </Group>
      </div>
    </section>
  )
}

/** 브라우저 탭 대신 독립 창(PWA)으로 설치하는 안내. 이미 독립 창이거나 설치를 마쳤으면 숨긴다. */
function AppInstallRow() {
  const t = useT()
  const narrow = useNarrow()
  const pwa = usePwaInstall()
  if (pwa.standalone || pwa.installed) return null
  return (
    <div style={{ marginTop: 24 }}>
      <Group>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: rowMin(narrow), padding: '4px 16px' }}>
          <Name>{t('settings.appInstall.title')}</Name>
          {pwa.canPrompt && (
            <Button
              type="button"
              tone="primary"
              height={narrow ? 44 : 32}
              paddingX={14}
              fontSize={14}
              disabled={pwa.prompting}
              busy={pwa.prompting}
              onClick={() => void promptPwaInstall()}
            >
              {t('settings.appInstall.action')}
            </Button>
          )}
        </div>
      </Group>
      <GroupNote>{t(pwa.canPrompt ? 'settings.appInstall.notePrompt' : 'settings.appInstall.noteManual')}</GroupNote>
    </div>
  )
}

/** 자동 재개 설정. 불러오지 못하면(옛 서버: 404) 스위치를 끄고 안내만 보인다. */
export function AutoResumeSection({ hideTitle }: { hideTitle?: boolean }) {
  const t = useT()
  const narrow = useNarrow()
  const [cfg, setCfg] = useState<AutoResumeSettings | null | undefined>(undefined) // undefined=불러오는 중, null=지원 안 함
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)
  const [toggling, setToggling] = useState(false)
  // 저장은 한 줄로 세운다. 글을 고치다 바로 스위치를 누르면 blur 저장 뒤에 이어서 보낸다.
  const queue = useRef(Promise.resolve())
  const waiting = useRef(0)
  useEffect(() => {
    let alive = true
    api.getAutoResumeSettings().then(
      (v) => {
        if (!alive) return
        setCfg(v)
        setText(v.text)
      },
      () => alive && setCfg(null),
    )
    return () => { alive = false }
  }, [])
  const save = (patch: { enabled?: boolean; text?: string }) => {
    waiting.current++
    setSaving(true)
    if (patch.enabled !== undefined) setToggling(true)
    queue.current = queue.current.then(async () => {
      try {
        const v = await api.putAutoResumeSettings(patch)
        setCfg(v)
        // 실패했거나 스위치만 저장한 때는 입력 중인 글을 덮어쓰지 않는다.
        if (patch.text !== undefined) setText(v.text)
      } catch (e) {
        actions.showError(errMsg(e))
      } finally {
        if (patch.enabled !== undefined) setToggling(false)
        if (--waiting.current === 0) setSaving(false)
      }
    })
  }
  const usable = !!cfg && !saving
  const switchable = !!cfg && !toggling
  return (
    <section>
      {!hideTitle && <GroupTitle>{t('settings.section.autoResume')}</GroupTitle>}
      <Group>
        <label style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: rowMin(narrow), padding: '0 16px', cursor: switchable ? 'pointer' : 'default' }}>
          <span aria-hidden style={{ flex: 1, minWidth: 0, fontSize: 15, color: C.label }}>{t('settings.autoResume.enable')}</span>
          {saving && <Spinner size={14} thickness={2} style={{ flexShrink: 0 }} />}
          <Switch
            className={narrow ? 'hit-44' : undefined}
            on={!!cfg?.enabled}
            disabled={!switchable}
            label={t('settings.autoResume.enable')}
            onChange={() => cfg && save({ enabled: !cfg.enabled })}
          />
        </label>
        <Sep />
        {/* 폰에서는 이름 옆에 두면 기본 문장도 잘려서 아래 줄 전체를 내준다. */}
        <label style={{ display: 'flex', flexDirection: narrow ? 'column' : 'row', alignItems: narrow ? 'stretch' : 'center', gap: narrow ? 8 : 12, minHeight: rowMin(narrow), padding: narrow ? '12px 16px' : '0 16px' }}>
          <span style={{ flexShrink: 0, width: narrow ? undefined : 110, fontSize: 15, color: C.label }}>{t('settings.autoResume.text')}</span>
          <input
            type="text"
            className="group-field"
            maxLength={2000}
            disabled={!usable}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => cfg && text.trim() !== cfg.text && save({ text: text.trim() })}
            onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
            style={{ flex: narrow ? 'none' : 1, minWidth: 0, height: narrow ? 44 : 36, boxSizing: 'border-box', padding: '0 12px', border: `1px solid ${C.sep}`, borderRadius: R.field, background: C.cell2, fontSize: 15, fontFamily: 'inherit', color: C.label, textAlign: narrow ? 'left' : 'right' }}
          />
          {saving && <Spinner size={14} thickness={2} style={{ flexShrink: 0, alignSelf: narrow ? 'flex-end' : undefined }} />}
        </label>
      </Group>
      <GroupNote>{cfg === null ? t('settings.autoResume.unavailable') : t('settings.autoResume.note')}</GroupNote>
    </section>
  )
}

// 권한 API가 없으면 막힌 것으로 보지 않는다. 접근 자체가 실패해도 설정 화면이 죽지 않게 한다.
function notificationsDenied(): boolean {
  if (typeof Notification === 'undefined') return false
  try {
    return Notification.permission === 'denied'
  } catch {
    // 권한 조회가 차단된 브라우저도 알림 기능 탐지를 계속한다.
    return false
  }
}

export function PushSection({ hideTitle }: { hideTitle?: boolean }) {
  const s = useStore()
  const t = useT()
  const narrow = useNarrow()
  const [busy, setBusy] = useState(false)
  const supported = typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window
  const denied = notificationsDenied()
  const available = supported && !!s.vapidPublic && !denied
  const on = s.pushEnabled
  const note = !supported
    ? t('settings.push.unsupported')
    : !s.vapidPublic
      ? t('settings.push.noVapid')
      : denied
        ? t('settings.push.denied')
        : t('settings.push.note')

  function toggle() {
    if (!available || busy) return
    setBusy(true)
    const job = on ? actions.disablePush() : actions.enablePush()
    void Promise.resolve(job).finally(() => setBusy(false))
  }

  return (
    <section>
      {!hideTitle && <GroupTitle>{t('settings.section.push')}</GroupTitle>}
      <Group>
        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            minHeight: rowMin(narrow),
            padding: '0 16px',
            cursor: available && !busy ? 'pointer' : 'default',
          }}
        >
          <span aria-hidden style={{ flex: 1, minWidth: 0, fontSize: 15, color: C.label }}>{t('settings.push.title')}</span>
          {busy && <Spinner size={14} thickness={2} style={{ flexShrink: 0 }} />}
          <Switch
            className={narrow ? 'hit-44' : undefined}
            on={available && on}
            disabled={!available || busy}
            label={t('settings.push.title')}
            onChange={toggle}
          />
        </label>
      </Group>
      <GroupNote>{note}</GroupNote>
      <HidePreviewRow />
      <NotifyChannelsPanel />
    </section>
  )
}

/** 잠금화면 알림 내용 숨기기. 불러오는 동안과 실패 때는 비활성이고, 저장 실패 시 원래 값을 유지한다. */
function HidePreviewRow() {
  const t = useT()
  const narrow = useNarrow()
  const [hide, setHide] = useState<boolean | undefined>(undefined) // undefined=불러오는 중이거나 실패
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let alive = true
    api.pushPrivacy().then((r) => alive && setHide(r.hidePreview), () => {})
    return () => { alive = false }
  }, [])
  const usable = hide !== undefined && !saving
  const toggle = async () => {
    if (!usable) return
    setSaving(true)
    try {
      const r = await api.setPushPrivacy(!hide)
      setHide(r.hidePreview)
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
          <span aria-hidden style={{ flex: 1, minWidth: 0, fontSize: 15, color: C.label }}>{t('settings.push.hidePreview.title')}</span>
          {saving && <Spinner size={14} thickness={2} style={{ flexShrink: 0 }} />}
          <Switch
            className={narrow ? 'hit-44' : undefined}
            on={!!hide}
            disabled={!usable}
            label={t('settings.push.hidePreview.title')}
            onChange={() => void toggle()}
          />
        </label>
      </Group>
      <GroupNote>{t('settings.push.hidePreview.note')}</GroupNote>
    </div>
  )
}

export function TroubleSection({ hideTitle }: { hideTitle?: boolean }) {
  const t = useT()
  const [refreshing, setRefreshing] = useState(false)
  return (
    <section>
      {!hideTitle && <GroupTitle>{t('settings.section.trouble')}</GroupTitle>}
      <Group>
        <TextRow color={C.tint} busy={refreshing} onClick={() => { setRefreshing(true); hardRefresh() }}>{t('settings.refresh.title')}</TextRow>
        <Sep />
        <TextRow color={C.del} onClick={requestRestart}>{t('settings.restart.title')}</TextRow>
      </Group>
      <GroupNote>{t('settings.trouble.note')}</GroupNote>
    </section>
  )
}
