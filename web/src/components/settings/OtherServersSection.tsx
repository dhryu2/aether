// 설정 > 서버 정보의 「다른 Aether 서버」 묶음. 목록과 로그인은 주 서버가 들고 있어, 어느 서버를 보고 있든 주 서버 기준으로 관리한다.
import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent, type RefObject } from 'react'
import { MoreHorizontal, Plus, RefreshCw } from 'lucide-react'
import type { RemoteServerView } from '@shared/http'
import { api } from '../../lib/api'
import { errMsg } from '../../lib/errors'
import { useT } from '../../lib/i18n'
import { actions, useStore } from '../../lib/store'
import { C, R } from '../../design/tokens'
import { Button, Dot, IconButton } from '../ui'
import { MenuItem } from '../WorkMenu'
import { Group, GroupNote, GroupTitle, Sep, TextRow } from './parts'
import { useNarrow } from './settingsLayout'

type Form = { id?: string; relogin?: boolean; name: string; url: string; password: string }
const EMPTY: Form = { name: '', url: '', password: '' }
const URL_CODES = ['invalid_url', 'duplicate', 'limit', 'self_server', 'not_aether', 'unreachable', 'access_denied', 'not_found']
const PASSWORD_CODES = ['password_required', 'login_failed', 'login_locked']
const STATUS_COLOR = { online: C.ok, offline: C.label3, auth_required: C.attn, unknown: C.label3 } as const
/** 예전 화면이 이 브라우저에만 적어 둔 주소 목록. */
const LEGACY_KEY = 'aether.serverBookmarks'

const trimUrl = (url: string) => url.trim().replace(/\/+$/, '').toLowerCase()

function readLegacy(): { name: string; url: string }[] {
  try {
    const list = JSON.parse(localStorage.getItem(LEGACY_KEY) ?? '[]') as { name?: unknown; url?: unknown }[]
    return list.flatMap((b) => (typeof b?.url === 'string' ? [{ name: typeof b.name === 'string' ? b.name : '', url: b.url }] : []))
  } catch {
    return []
  }
}
function writeLegacy(list: { name: string; url: string }[]) {
  try {
    if (list.length) localStorage.setItem(LEGACY_KEY, JSON.stringify(list))
    else localStorage.removeItem(LEGACY_KEY)
  } catch { /* 저장소가 막혀 있으면 다음에 다시 보인다 */ }
}

export function OtherServersSection() {
  const t = useT()
  const narrow = useNarrow()
  const { remotes, activeRemoteId, serversFocus } = useStore()
  const [form, setForm] = useState<Form>(EMPTY)
  const [formOpen, setFormOpen] = useState(false)
  const [error, setError] = useState<{ field: 'url' | 'password' | 'form'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState<string | null>(null)
  const [legacy, setLegacy] = useState(readLegacy)
  const root = useRef<HTMLDivElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const addRef = useRef<HTMLDivElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const urlRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  const nameId = useId()
  const urlId = useId()
  const passwordId = useId()
  const helpId = useId()
  const errorId = useId()
  const titleId = useId()
  const height = narrow ? 44 : 32
  // 등록한 서버가 없으면 폼이 곧 할 일이라 늘 펼친다.
  const showForm = formOpen || remotes.length === 0
  const editing = remotes.find((r) => r.id === form.id)
  const saved = legacy.filter((b) => !remotes.some((r) => trimUrl(r.url) === trimUrl(b.url)) && trimUrl(b.url) !== trimUrl(window.location.origin))

  useEffect(() => { void actions.refreshRemotes() }, [])

  const reveal = (input: RefObject<HTMLInputElement | null>) => {
    setFormOpen(true)
    requestAnimationFrame(() => {
      const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
      formRef.current?.scrollIntoView({ block: 'nearest', behavior })
      input.current?.focus({ preventScroll: true })
    })
  }
  const open = (next: Form, input: RefObject<HTMLInputElement | null>) => {
    setForm(next)
    setError(null)
    reveal(input)
  }
  const edit = (r: RemoteServerView) => open({ id: r.id, name: r.name, url: r.url, password: '' }, nameRef)
  const relogin = (r: RemoteServerView) => open({ id: r.id, relogin: true, name: r.name, url: r.url, password: '' }, passwordRef)
  const closeForm = () => {
    setForm(EMPTY) // 비밀번호는 바로 지운다
    setError(null)
    setFormOpen(false)
    // 폼이 접히면 초점이 사라지므로 추가 줄로 옮긴다.
    requestAnimationFrame(() => addRef.current?.querySelector('button')?.focus())
  }

  // 「서버 관리」·「다시 로그인」으로 열렸으면 이 묶음으로 옮긴다.
  useEffect(() => {
    if (!serversFocus) return
    // shortcut: 위 칸들이 늦게 채워지며 자리가 밀려 잠깐 기다린다. 더 느린 화면이 생기면 높이 변화를 지켜보는 쪽으로 바꾼다.
    const timer = window.setTimeout(() => {
      root.current?.scrollIntoView({ block: 'start' })
      const target = remotes.find((r) => r.id === serversFocus.loginId)
      if (target) relogin(target)
      actions.clearServersFocus()
    }, 350)
    return () => window.clearTimeout(timer)
  }, [serversFocus])

  const fail = (e: unknown) => {
    const { code = '', retryAfter } = e as { code?: string; retryAfter?: number }
    const field = URL_CODES.includes(code) ? 'url' : PASSWORD_CODES.includes(code) ? 'password' : 'form'
    setError({ field, text: field === 'form' ? errMsg(e) : t(`settings.servers.error.${code}`, { n: retryAfter ?? 60 }) })
    const ref = field === 'url' ? urlRef : field === 'password' ? passwordRef : null
    requestAnimationFrame(() => ref?.current?.focus())
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy || !form.url.trim()) return
    // 비밀번호 없이 보내면 서버는 이름만 바꾼 것으로 보고 성공으로 답한다.
    const target = remotes.find((r) => r.id === form.id)
    if (target?.status === 'auth_required' && target.authMode === 'password' && !form.password && trimUrl(form.url.trim()) === trimUrl(target.url) && form.name.trim() === target.name) {
      return fail({ code: 'password_required' })
    }
    setBusy(true)
    setError(null)
    const body = { name: form.name.trim() || undefined, url: form.url.trim(), password: form.password || undefined }
    try {
      actions.upsertRemote(form.id ? await api.updateRemote(form.id, body) : await api.addRemote(body))
      closeForm()
      const rest = legacy.filter((b) => trimUrl(b.url) !== trimUrl(body.url))
      if (rest.length !== legacy.length) { writeLegacy(rest); setLegacy(rest) }
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  const check = async (id: string) => {
    setChecking(id)
    try {
      actions.upsertRemote(await api.checkRemote(id))
    } catch (e) {
      actions.showError(errMsg(e))
    } finally {
      setChecking(null)
    }
  }

  const remove = (r: RemoteServerView) => actions.showConfirm({
    tone: 'danger',
    title: r.name,
    message: t('settings.servers.removeBody'),
    confirmLabel: t('settings.servers.remove'),
    onConfirm: async () => {
      if (r.id === activeRemoteId) void actions.switchServer(null)
      try {
        await api.deleteRemote(r.id)
        actions.forgetRemote(r.id)
      } catch (e) {
        actions.showError(errMsg(e)) // 서버를 바꾸면 확인 창이 이미 닫혀 있다
      }
    },
  })

  const openMore = (e: MouseEvent<HTMLButtonElement>, r: RemoteServerView) => {
    const rect = e.currentTarget.getBoundingClientRect()
    actions.openContextMenu({
      x: rect.right - 188,
      y: rect.bottom + 6,
      anchor: e.currentTarget,
      byKeyboard: e.detail === 0,
      items: (
        <>
          <MenuItem onClick={() => edit(r)}>{t('settings.servers.edit')}</MenuItem>
          <MenuItem danger onClick={() => {
            if (form.id === r.id) { setForm(EMPTY); setError(null); setFormOpen(false) }
            remove(r)
          }}>{t('settings.servers.remove')}</MenuItem>
        </>
      ),
    })
  }

  const statusText = (r: RemoteServerView) =>
    [t(`nav.servers.status.${r.status}`), r.status === 'online' && r.version ? t('settings.servers.version', { version: r.version }) : '', r.waitingCount ? t('nav.servers.waiting', { n: r.waitingCount }) : ''].filter(Boolean).join(' · ')
  const fieldStyle = { width: '100%', minWidth: 0, height: narrow ? 44 : 36, boxSizing: 'border-box', padding: '0 12px', border: `1px solid ${C.sep}`, borderRadius: R.field, background: C.cell2, fontSize: narrow ? 16 : 15, fontFamily: 'inherit', color: C.label } as const
  const labelStyle = { fontSize: 15, color: C.label, marginTop: 4 } as const
  const errorLine = <div id={errorId} role="alert" style={{ fontSize: 13, color: C.del }}>{error?.text}</div>
  const named = (name: string, key: string) => t('settings.servers.named', { name, action: t(key) })

  return (
    <div ref={root} style={{ marginTop: 24 }}>
      <GroupTitle>{t('settings.servers.title')}</GroupTitle>
      <Group>
        {remotes.length === 0 && <p style={{ margin: 0, padding: '12px 16px', fontSize: 13, color: C.label2 }}>{t('settings.servers.empty')}</p>}
        {remotes.map((r, i) => (
          <div key={r.id}>
            {i > 0 && <Sep />}
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: '8px 16px' }}>
              <span style={{ flex: '1 1 140px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: 15, color: C.label, overflowWrap: 'anywhere' }}>{r.name}</span>
                <span className="font-mono" style={{ fontSize: 12.5, color: C.label2, overflowWrap: 'anywhere' }}>{r.url}</span>
                <span className="inline-flex items-center" style={{ gap: 6, fontSize: 13, color: C.label2 }}>
                  <Dot color={STATUS_COLOR[r.status]} size={7} />
                  {statusText(r)}
                </span>
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, marginLeft: 'auto' }}>
                {r.status === 'auth_required'
                  ? <Button type="button" tone="primary" height={height} aria-label={named(r.name, 'settings.servers.relogin')} onClick={() => relogin(r)}>{t('settings.servers.relogin')}</Button>
                  : r.id === activeRemoteId
                    ? <span style={{ fontSize: 13, fontWeight: 600, color: C.tint, padding: '0 6px' }}>{t('nav.servers.viewing')}</span>
                    : <Button type="button" tone="tintSoft" height={height} aria-label={named(r.name, 'settings.servers.switch')} onClick={() => void actions.switchServer(r.id)}>{t('settings.servers.switch')}</Button>}
                <IconButton type="button" label={named(r.name, 'settings.servers.check')} title={t('settings.servers.check')} size={narrow ? 40 : 32} color={C.label2} className="press icon-ghost hit-44" lift={false} busy={checking === r.id} onClick={() => void check(r.id)}>
                  <RefreshCw size={15} aria-hidden />
                </IconButton>
                <IconButton type="button" label={named(r.name, 'settings.servers.more')} title={named(r.name, 'settings.servers.more')} aria-haspopup="menu" size={narrow ? 40 : 32} color={C.label2} className="press icon-ghost hit-44" lift={false} onClick={(e) => openMore(e, r)}>
                  <MoreHorizontal size={16} aria-hidden />
                </IconButton>
              </span>
            </div>
          </div>
        ))}
        {saved.length > 0 && (
          <>
            <Sep />
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: '8px 16px' }}>
              <span style={{ flex: '1 0 100%', fontSize: 13, color: C.label2 }}>{t('settings.servers.saved')}</span>
              {saved.map((b) => (
                <Button key={b.url} type="button" tone="gray" height={height} onClick={() => open({ name: b.name, url: b.url, password: '' }, urlRef)}>{b.name || b.url}</Button>
              ))}
              <Button type="button" tone="gray" height={height} onClick={() => { writeLegacy([]); setLegacy([]) }}>{t('settings.servers.clearSaved')}</Button>
            </div>
          </>
        )}
        <Sep />
        {showForm ? (
          <form ref={formRef} onSubmit={(e) => void submit(e)} noValidate aria-labelledby={editing ? titleId : undefined} style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '8px 16px 12px' }}>
            {editing && (
              <div id={titleId} style={{ fontSize: 15, fontWeight: 600, color: C.label, overflowWrap: 'anywhere' }}>
                {t(form.relogin ? 'settings.servers.reloginTitle' : 'settings.servers.editTitle', { name: editing.name })}
              </div>
            )}
            <label htmlFor={nameId} style={labelStyle}>{t('settings.servers.name')}</label>
            <input ref={nameRef} id={nameId} className="group-field" autoComplete="off" maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} style={fieldStyle} />
            <label htmlFor={urlId} style={labelStyle}>{t('settings.servers.url')}</label>
            <input
              ref={urlRef}
              id={urlId}
              type="url"
              required
              className="group-field"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="https://desk.example.test:8787"
              aria-invalid={error?.field === 'url' ? true : undefined}
              aria-describedby={error?.field === 'url' ? errorId : undefined}
              value={form.url}
              onChange={(e) => { setForm({ ...form, url: e.target.value }); setError(null) }}
              style={fieldStyle}
            />
            {error?.field === 'url' && errorLine}
            <label htmlFor={passwordId} style={labelStyle}>{t('settings.servers.password')}</label>
            <input
              ref={passwordRef}
              id={passwordId}
              type="password"
              className="group-field"
              autoComplete="current-password"
              aria-invalid={error?.field === 'password' ? true : undefined}
              aria-describedby={error?.field === 'password' ? `${helpId} ${errorId}` : helpId}
              value={form.password}
              onChange={(e) => { setForm({ ...form, password: e.target.value }); setError(null) }}
              style={fieldStyle}
            />
            <div id={helpId} style={{ fontSize: 13, color: C.label2 }}>{t('settings.servers.passwordHelp')}</div>
            {error && error.field !== 'url' && errorLine}
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <Button type="submit" tone="gray" height={narrow ? 44 : 36} busy={busy} disabled={!form.url.trim()}>{t(form.id ? 'settings.servers.save' : 'settings.servers.add')}</Button>
              {(form.id || remotes.length > 0) && <Button type="button" tone="gray" height={narrow ? 44 : 36} onClick={closeForm}>{t('common.cancel')}</Button>}
            </div>
          </form>
        ) : (
          <div ref={addRef}>
            <TextRow color={C.tint} onClick={() => open(EMPTY, urlRef)}>
              <span className="inline-flex items-center" style={{ gap: 8 }}>
                <Plus size={16} aria-hidden />
                {t('settings.servers.addServer')}
              </span>
            </TextRow>
          </div>
        )}
      </Group>
      <GroupNote>{t('settings.servers.note')}</GroupNote>
    </div>
  )
}
