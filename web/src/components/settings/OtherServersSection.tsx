// 설정 > 서버 정보의 「다른 Aether 서버」 묶음. 주소 북마크일 뿐이라 서버에는 저장하지 않는다.
import { useId, useState, useSyncExternalStore, type FormEvent } from 'react'
import { useT } from '../../lib/i18n'
import { isCurrentServer, readBookmarks, removeBookmark, saveBookmark, subscribeBookmarks, type BookmarkError } from '../../lib/serverBookmarks'
import { C, R } from '../../design/tokens'
import { Button } from '../ui'
import { Group, GroupNote, GroupTitle, Sep } from './parts'
import { useNarrow } from './settingsLayout'

const EMPTY = { id: undefined as string | undefined, name: '', url: '' }

export function OtherServersSection() {
  const t = useT()
  const narrow = useNarrow()
  const list = useSyncExternalStore(subscribeBookmarks, readBookmarks)
  const [form, setForm] = useState(EMPTY)
  const [error, setError] = useState<BookmarkError | null>(null)
  const nameId = useId()
  const urlId = useId()
  const errorId = useId()
  const height = narrow ? 44 : 32

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const failed = saveBookmark(form)
    setError(failed)
    if (!failed) setForm(EMPTY)
  }
  const fieldStyle = { width: '100%', minWidth: 0, height: narrow ? 44 : 36, boxSizing: 'border-box', padding: '0 12px', border: `1px solid ${C.sep}`, borderRadius: R.field, background: C.cell2, fontSize: narrow ? 16 : 15, fontFamily: 'inherit', color: C.label } as const

  return (
    <div style={{ marginTop: 24 }}>
      <GroupTitle>{t('settings.servers.title')}</GroupTitle>
      <Group>
        {list.length === 0 && <p style={{ margin: 0, padding: '12px 16px', fontSize: 13, color: C.label2 }}>{t('settings.servers.empty')}</p>}
        {list.map((b, i) => (
          <div key={b.id}>
            {i > 0 && <Sep />}
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: '8px 16px' }}>
              <span style={{ flex: narrow ? '1 0 100%' : 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: 15, color: C.label, overflowWrap: 'anywhere' }}>{b.name}</span>
                <span style={{ fontSize: 13, color: C.label2, overflowWrap: 'anywhere' }}>{b.url}</span>
              </span>
              {isCurrentServer(b.url, window.location.origin)
                ? <span style={{ flex: narrow ? 1 : undefined, fontSize: 13, color: C.label2 }}>{t('nav.servers.current')}</span>
                : <a href={b.url} rel="noreferrer" aria-label={t('settings.servers.openNamed', { name: b.name })} style={{ flex: narrow ? 1 : undefined, display: 'inline-flex', alignItems: 'center', minHeight: height, padding: narrow ? 0 : '0 8px', fontSize: 14, color: C.tint }}>{t('settings.servers.open')}</a>}
              <Button type="button" tone="gray" height={height} aria-label={t('settings.servers.editNamed', { name: b.name })} onClick={() => { setForm(b); setError(null) }}>{t('settings.servers.edit')}</Button>
              <Button type="button" tone="gray" height={height} aria-label={t('settings.servers.removeNamed', { name: b.name })} onClick={() => { setError(removeBookmark(b.id)); if (form.id === b.id) setForm(EMPTY) }}>{t('settings.servers.remove')}</Button>
            </div>
          </div>
        ))}
        <Sep />
        <form onSubmit={submit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '8px 16px 12px' }}>
          <label htmlFor={nameId} style={{ fontSize: 15, color: C.label }}>{t('settings.servers.name')}</label>
          <input id={nameId} className="group-field" autoComplete="off" maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} style={fieldStyle} />
          <label htmlFor={urlId} style={{ fontSize: 15, color: C.label, marginTop: 4 }}>{t('settings.servers.url')}</label>
          <input
            id={urlId}
            type="url"
            className="group-field"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="https://desk.example.test:8787"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            value={form.url}
            onChange={(e) => { setForm({ ...form, url: e.target.value }); setError(null) }}
            style={fieldStyle}
          />
          {error && <div id={errorId} role="alert" style={{ fontSize: 13, color: C.del }}>{t(`settings.servers.error.${error}`)}</div>}
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <Button type="submit" tone="gray" height={narrow ? 44 : 36} disabled={!form.url.trim()}>{t(form.id ? 'settings.servers.save' : 'settings.servers.add')}</Button>
            {form.id && <Button type="button" tone="gray" height={narrow ? 44 : 36} onClick={() => { setForm(EMPTY); setError(null) }}>{t('common.cancel')}</Button>}
          </div>
        </form>
      </Group>
      <GroupNote>{t('settings.servers.note')}</GroupNote>
    </div>
  )
}
