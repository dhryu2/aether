// 「복사본에서 작업」을 켰을 때만 보이는 묶음: 시작 브랜치와 복사본 준비 설정.
//   폴더가 바뀌면 부모가 key를 바꿔 다시 읽고 입력도 처음으로 돌아간다. 늦게 온 응답은 버린다.
import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { ProjectBranchesResponse, WorktreeSetup, WorktreeSetupResponse } from '@shared/project'
import { C } from '../../design/tokens'
import { api } from '../../lib/api'
import { errMsg } from '../../lib/errors'
import { useT } from '../../lib/i18n'
import { Button, Collapse } from '../ui'
import { ModelBlock } from './blocks'
import { fieldStyle } from './fieldStyle'

const note = { fontSize: 13, color: C.label2, lineHeight: 1.45, margin: 0, padding: '0 16px' } as const

type Form = { paths: string; setup: string; teardown: string }

const toForm = (s: WorktreeSetup | null | undefined): Form => ({
  paths: (s?.copyPaths ?? []).join('\n'),
  setup: s?.setupCommand ?? '',
  teardown: s?.teardownCommand ?? '',
})

const toSetup = (f: Form): WorktreeSetup => ({
  copyPaths: f.paths.split('\n').map((p) => p.trim()).filter(Boolean),
  ...(f.setup.trim() ? { setupCommand: f.setup.trim() } : {}),
  ...(f.teardown.trim() ? { teardownCommand: f.teardown.trim() } : {}),
})

const same = (a: Form, b: Form) => JSON.stringify(toSetup(a)) === JSON.stringify(toSetup(b))

export function CopyOptions({ folder, baseBranch, onBaseBranch, creating }: {
  folder: string
  /** 고른 시작 브랜치. 빈 값은 현재 브랜치다. */
  baseBranch: string
  onBaseBranch: (branch: string) => void
  creating: boolean
}) {
  const t = useT()
  const [branches, setBranches] = useState<ProjectBranchesResponse | 'failed' | null>(null)
  const [setup, setSetup] = useState<WorktreeSetupResponse | null>(null)
  const [setupFailed, setSetupFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [branchRetry, setBranchRetry] = useState(0)
  const [form, setForm] = useState<Form>(() => toForm(null))
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  useEffect(() => {
    let alive = true
    api.folderProjectBranches(folder)
      .then((r) => { if (alive) setBranches(r) })
      .catch(() => { if (alive) setBranches('failed') })
    return () => { alive = false }
  }, [folder, branchRetry])

  useEffect(() => {
    let alive = true
    setSetupFailed(false)
    api.folderWorktreeSetup(folder)
      .then((r) => { if (alive) { setSetup(r); setForm(toForm(r.saved)) } })
      .catch(() => { if (alive) setSetupFailed(true) })
    return () => { alive = false }
  }, [folder, retry])

  const list = branches && branches !== 'failed' ? branches : null
  const current = list?.current
  const dirty = !!setup && !same(form, toForm(setup.saved))
  const suggested = setup?.suggested && !same(toForm(setup.suggested), toForm(setup.saved)) ? setup.suggested : null

  async function save() {
    setSaving(true)
    setSaveError('')
    try {
      const r = await api.saveFolderWorktreeSetup(folder, toSetup(form))
      setSetup(r)
      setForm(toForm(r.saved))
    } catch (e) {
      setSaveError(errMsg(e))
    } finally {
      setSaving(false)
    }
  }

  const input = (label: string, key: 'setup' | 'teardown') => (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, color: C.label2 }}>
      {label}
      <input className="sheet-field" value={form[key]} maxLength={500} disabled={creating || saving} onChange={(e) => setForm({ ...form, [key]: e.target.value })} style={{ ...fieldStyle(), height: 44, padding: '0 16px' }} />
    </label>
  )

  return (
    <div data-session-opt="copy-options" style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
      <ModelBlock
        label={t('session.newSession.copy.baseBranch')}
        defaultLabel={current ? t('session.newSession.copy.currentBranch', { branch: current }) : t('session.newSession.copy.current')}
        emptyNote={branches === null ? t('brain.loading') : t('session.newSession.copy.noBranches')}
        rows={(list?.branches ?? []).filter((b) => b !== current).map((b) => ({ value: b, displayName: b }))}
        value={baseBranch}
        disabled={creating}
        onChange={onBaseBranch}
        sessionOpt="new-session-branch"
      />
      {branches === 'failed' && (
        <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <p style={{ ...note, flex: 1, color: C.attn }}>{t('session.newSession.copy.branchesFailed')}</p>
          <Button tone="gray" height={44} onClick={() => { setBranches(null); setBranchRetry((n) => n + 1) }}>{t('session.newSession.copy.retry')}</Button>
        </div>
      )}

      <button
        type="button"
        className="press"
        aria-expanded={open}
        aria-controls="new-session-copy-setup"
        onClick={() => setOpen((v) => !v)}
        style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 16px', border: 'none', background: 'transparent', color: C.tint, font: 'inherit', fontSize: 15, cursor: 'pointer', textAlign: 'left' }}
      >
        <ChevronRight size={16} aria-hidden className="chev-rot" data-open={open ? '1' : undefined} />
        {t('session.newSession.copy.setup')}
      </button>
      <Collapse open={open} id="new-session-copy-setup">
        {setupFailed ? (
          <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <p style={{ ...note, flex: 1, color: C.attn }}>{t('session.newSession.copy.loadFailed')}</p>
            <Button tone="gray" height={44} onClick={() => setRetry((n) => n + 1)}>{t('session.newSession.copy.retry')}</Button>
          </div>
        ) : !setup ? (
          <p role="status" style={note}>{t('brain.loading')}</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <p style={note}>{t('session.newSession.copy.runsHere')}</p>
            {suggested && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12, borderRadius: 12, background: C.cell }}>
                <p style={{ ...note, padding: 0 }}>{t('session.newSession.copy.suggested')}</p>
                <pre className="font-mono" style={{ margin: 0, fontSize: 12, lineHeight: 1.45, color: C.label, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {[
                    suggested.copyPaths.length ? `${t('session.newSession.copy.paths')}\n${suggested.copyPaths.join('\n')}` : '',
                    suggested.setupCommand ? `${t('session.newSession.copy.setupCommand')}\n${suggested.setupCommand}` : '',
                    suggested.teardownCommand ? `${t('session.newSession.copy.teardownCommand')}\n${suggested.teardownCommand}` : '',
                  ].filter(Boolean).join('\n\n')}
                </pre>
                <Button tone="gray" height={44} disabled={creating || saving} onClick={() => setForm(toForm(suggested))}>{t('session.newSession.copy.useSuggested')}</Button>
              </div>
            )}
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, color: C.label2 }}>
              {t('session.newSession.copy.paths')}
              <textarea className="sheet-field" value={form.paths} placeholder=".env" rows={3} disabled={creating || saving} onChange={(e) => setForm({ ...form, paths: e.target.value })} style={{ ...fieldStyle(), padding: '12px 16px', resize: 'vertical', lineHeight: 1.45 }} />
            </label>
            {input(t('session.newSession.copy.setupCommand'), 'setup')}
            {input(t('session.newSession.copy.teardownCommand'), 'teardown')}
            {saveError && <p role="alert" style={{ ...note, color: C.del }}>{saveError}</p>}
            <Button tone="gray" height={44} disabled={!dirty || creating} busy={saving} onClick={() => void save()}>{t('session.newSession.copy.save')}</Button>
          </div>
        )}
      </Collapse>
      {dirty && <p role="status" style={note}>{t('session.newSession.copy.unsaved')}</p>}
      {creating && setup?.saved?.setupCommand && <p role="status" style={note}>{t('session.newSession.copy.running')}</p>}
    </div>
  )
}
