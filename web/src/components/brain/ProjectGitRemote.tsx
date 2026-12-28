// 「변경」 탭의 원격 묶음: 브랜치 전환, push, PR, 실패한 CI 로그 넘기기.
//   브랜치 정보는 변경 사항을 다시 읽을 때마다, PR은 GitHub까지 다녀와 느리므로 대상이나 브랜치가 바뀔 때와 새로고침·push·PR 생성 뒤에만 읽는다.
//   대상이 바뀌면 부모가 key를 바꿔 상태가 함께 초기화된다.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronsUpDown, ExternalLink, GitBranch } from 'lucide-react'
import type { ProjectBranchesResponse, ProjectPrResponse, ProjectPullRequest } from '@shared/project'
import { C, R } from '../../design/tokens'
import { projectTargetApi, targetKey, type ProjectTarget } from '../../lib/projectTarget'
import { ciFixPrompt } from '../../lib/projectChanges'
import { useDismiss } from '../../lib/hooks'
import { useT } from '../../lib/i18n'
import { actions } from '../../lib/store'
import { Button, Collapse, PopoverSurface, Switch } from '../ui'
import type { ProjectChanges } from './useProjectChanges'

const note = { fontSize: 13, lineHeight: 1.45, color: C.label2 } as const
const field = { width: '100%', boxSizing: 'border-box', minHeight: 44, padding: '10px 12px', border: 'none', borderRadius: R.field, background: C.fill, color: C.label, fontSize: 15, fontFamily: 'inherit' } as const

type Props = {
  pc: ProjectChanges
  target: ProjectTarget
  /** 새로고침을 누를 때마다 오른다. */
  refresh: number
  /** 커밋할 변경이 없으면 Push가 화면의 강조 단추다. */
  clean: boolean
  lastSubject: string
  pending: string[]
  run: (key: string, fn: () => Promise<unknown>) => Promise<boolean>
  onSendToChat: (text: string, noticeTitle?: string, noticeMsg?: string) => void
}

export function ProjectGitRemote({ pc, target, refresh, clean, lastSubject, pending, run, onSendToChat }: Props) {
  const t = useT()
  const key = targetKey(target)
  const [info, setInfo] = useState<ProjectBranchesResponse | null>(null)
  const [infoFailed, setInfoFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [prNonce, setPrNonce] = useState(0)
  const [infoLoading, setInfoLoading] = useState(false)
  const [prLoading, setPrLoading] = useState(false)
  const [pr, setPr] = useState<{ branch: string; res: ProjectPrResponse | null } | null>(null)
  // 대상 객체는 세션 목록이 바뀔 때마다 새로 만들어진다. 효과는 키로만 다시 돌고 최신 대상은 ref에서 읽는다.
  const targetRef = useRef(target)
  useEffect(() => { targetRef.current = target }, [target])

  useEffect(() => {
    let alive = true
    projectTargetApi.branches(targetRef.current)
      .then((r) => { if (alive) { setInfo(r); setInfoFailed(false) } })
      .catch(() => { if (alive) setInfoFailed(true) })
      .finally(() => { if (alive) setInfoLoading(false) })
    return () => { alive = false }
  }, [key, pc.rev, retry])

  const branch = info ? info.current ?? '' : null
  useEffect(() => {
    if (!branch) return
    let alive = true
    projectTargetApi.pr(targetRef.current)
      .then((res) => { if (alive) setPr({ branch, res }) })
      .catch(() => { if (alive) setPr({ branch, res: null }) })
      .finally(() => { if (alive) setPrLoading(false) })
    return () => { alive = false }
  }, [key, branch, refresh, prNonce])

  const retryInfo = () => { setInfoLoading(true); setRetry((n) => n + 1) }
  if (!info) {
    if (!infoFailed) return null
    return <Failed text={t('project.git.branchesFailed')} busy={infoLoading} onRetry={retryInfo} />
  }
  if (!info.isGit) return null

  const push = info.push
  const pushable = !!push && (push.ahead > 0 || push.needsUpstream)
  const reloadPr = () => { setPrLoading(true); setPrNonce((n) => n + 1) }

  const checkout = async (name: string, create: boolean) => {
    const ok = await run('checkout', () => projectTargetApi.checkout(target, { branch: name, ...(create ? { create } : {}) }))
    if (ok) reloadPr()
    return ok
  }

  function confirmPush() {
    if (!push) return
    const to = { remote: push.remote, branch: push.branch }
    actions.showConfirm({
      tone: 'neutral',
      title: t('project.git.push.confirmTitle', to),
      message: [
        t('project.git.push.count', { n: push.ahead }),
        push.needsUpstream ? t('project.git.push.first') : '',
        t('project.git.push.noHooks'),
      ].filter(Boolean).join('\n'),
      confirmLabel: t('project.git.push.button'),
      onConfirm: () => void (async () => {
        const ok = await run('push', () => projectTargetApi.push(target, { branch: push.branch, setUpstream: push.needsUpstream }))
        if (!ok) return
        reloadPr()
        actions.showNotice({ title: t('project.git.push.done'), message: `${to.remote}/${to.branch}` })
      })(),
    })
  }

  const current = pr && pr.branch === info.current ? pr.res : undefined

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {infoFailed && <Failed text={t('project.git.branchesFailed')} busy={infoLoading} onRetry={retryInfo} />}
      <div className="flex items-center" style={{ gap: 8 }}>
        <BranchPicker info={info} busy={pending.includes('checkout')} onPick={checkout} />
        {push && (
          <Button tone={clean && push.ahead > 0 ? 'primary' : 'gray'} height={44} disabled={!pushable} busy={pending.includes('push')} onClick={confirmPush}>
            {push.ahead > 0 ? t('project.git.push.buttonCount', { n: push.ahead }) : t('project.git.push.button')}
          </Button>
        )}
      </div>
      {current === null && <Failed text={t('project.git.pr.failed')} busy={prLoading} onRetry={reloadPr} />}
      {current?.available && (current.pr
        ? <PrRow pr={current.pr} />
        : <PrCreate
            key={info.current}
            target={target}
            unpushed={!push || push.needsUpstream || push.ahead > 0}
            lastSubject={lastSubject}
            busy={pending.includes('pr')}
            reloading={prLoading}
            run={run}
            onCreated={reloadPr}
          />)}
      {current?.available && !!current.pr?.checks.failed && (
        <Button
          tone="gray"
          height={44}
          fullWidth
          busy={pending.includes('ci')}
          onClick={() => void run('ci', async () => {
            const r = await projectTargetApi.ciFailedLog(target)
            if (!r.available || !r.run) {
              actions.showNotice({ title: t('project.git.ci.none') })
              return
            }
            const intro = t('project.git.ci.prompt') + (r.truncated ? ` ${t('project.git.ci.truncated')}` : '')
            onSendToChat(ciFixPrompt(intro, r.run, r.log), t('project.run.sent'))
          })}
        >
          {t('project.git.ci.button')}
        </Button>
      )}
    </div>
  )
}

function Failed({ text, busy, onRetry }: { text: string; busy: boolean; onRetry: () => void }) {
  const t = useT()
  return (
    <div role="status" className="flex items-center" style={{ gap: 8 }}>
      <span style={{ ...note, flex: 1, minWidth: 0, color: C.attn }}>{text}</span>
      <Button tone="gray" height={44} busy={busy} onClick={onRetry}>{t('brain.review.retry')}</Button>
    </div>
  )
}

// 새 작업 창의 모델 고르기와 같은 방식의 팝업 단추. 목록 아래에 새 브랜치 이름 칸이 있다.
function BranchPicker({ info, busy, onPick }: { info: ProjectBranchesResponse; busy: boolean; onPick: (name: string, create: boolean) => Promise<boolean> }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  useDismiss(wrapRef, () => setOpen(false), open)

  useEffect(() => {
    if (!open) return
    const list = listRef.current
    ;(list?.querySelector<HTMLElement>('[aria-selected="true"]') ?? list?.querySelector<HTMLElement>('[role="option"]'))?.focus({ preventScroll: true })
  }, [open])

  function close() {
    setOpen(false)
    triggerRef.current?.focus()
  }

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (!open) return
    if (e.key === 'Escape') {
      e.stopPropagation() // 뒤의 패널까지 닫히지 않게 여기서 멈춘다.
      close()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])]
    const at = items.indexOf(document.activeElement as HTMLElement)
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }

  async function create() {
    const next = name.trim()
    if (!next || busy) return
    if (await onPick(next, true)) {
      setName('')
      close()
    }
  }

  return (
    <div ref={wrapRef} onKeyDown={onKey} style={{ position: 'relative', flex: 1, minWidth: 0 }}>
      <Button
        ref={triggerRef}
        tone="gray"
        height={44}
        fullWidth
        busy={busy}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('project.git.branch.label', { name: info.current ?? t('project.git.branch.none') })}
        onClick={() => setOpen((v) => !v)}
      >
        <GitBranch size={15} aria-hidden style={{ flexShrink: 0 }} />
        <span className="truncate" style={{ minWidth: 0 }}>{info.current ?? t('project.git.branch.none')}</span>
        <ChevronsUpDown size={14} aria-hidden style={{ flexShrink: 0, color: C.label3 }} />
      </Button>
      {open && (
        <PopoverSurface align="left" style={{ width: 280 }}>
          <div ref={listRef} role="listbox" aria-label={t('project.git.branch.list')} style={{ maxHeight: 264, overflowY: 'auto' }}>
            {info.branches.map((b) => {
              const on = b === info.current
              return (
                <button
                  key={b}
                  type="button"
                  role="option"
                  aria-selected={on}
                  disabled={busy}
                  onClick={() => { close(); if (!on) void onPick(b, false) }}
                  className="press-row"
                  style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%', minHeight: 44, padding: '0 16px', border: 'none', background: 'transparent', cursor: 'pointer', textAlign: 'left', font: 'inherit', fontSize: 15, color: C.label }}
                >
                  <span className="truncate" style={{ flex: 1, minWidth: 0 }}>{b}</span>
                  {on && <Check size={16} aria-hidden style={{ color: C.tint, flexShrink: 0 }} />}
                </button>
              )
            })}
          </div>
          <div className="flex items-center" style={{ gap: 8, padding: 8, borderTop: `1px solid ${C.sep}` }}>
            <input
              aria-label={t('project.git.branch.newName')}
              placeholder={t('project.git.branch.newName')}
              value={name}
              maxLength={200}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void create()
                }
              }}
              style={{ ...field, flex: 1, minWidth: 0 }}
            />
            <Button tone="gray" height={44} paddingX={12} disabled={!name.trim()} busy={busy} onClick={() => void create()}>
              {t('project.git.branch.create')}
            </Button>
          </div>
        </PopoverSurface>
      )}
    </div>
  )
}

function PrRow({ pr }: { pr: ProjectPullRequest }) {
  const t = useT()
  const { checks } = pr
  const summary = [
    pr.isDraft ? t('project.git.pr.draft') : '',
    checks.total === 0 ? t('project.git.pr.noChecks') : '',
    checks.passed ? t('project.git.pr.passed', { n: checks.passed }) : '',
    checks.failed ? t('project.git.pr.failedChecks', { n: checks.failed }) : '',
    checks.pending ? t('project.git.pr.pending', { n: checks.pending }) : '',
  ].filter(Boolean).join(', ')
  const body = (
    <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <span className="truncate" style={{ fontSize: 14, fontWeight: 500, color: C.label }}>#{pr.number} {pr.title}</span>
      <span style={{ fontSize: 12, color: checks.failed ? C.del : C.label2 }}>{summary}</span>
    </span>
  )
  const style = { display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, padding: '8px 12px', borderRadius: R.field, background: C.cell, textDecoration: 'none' } as const
  // 주소는 서버가 받은 값 그대로라 https만 링크로 연다.
  return pr.url.startsWith('https:') ? (
    <a className="press-row" href={pr.url} target="_blank" rel="noreferrer noopener" style={style}>
      {body}
      <ExternalLink size={15} aria-hidden style={{ flexShrink: 0, color: C.label3 }} />
    </a>
  ) : <div style={style}>{body}</div>
}

function PrCreate({ target, unpushed, lastSubject, busy, reloading, run, onCreated }: {
  target: ProjectTarget
  unpushed: boolean
  lastSubject: string
  busy: boolean
  /** PR 상태를 다시 읽는 중. */
  reloading: boolean
  run: Props['run']
  onCreated: () => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [draft, setDraft] = useState(false)

  function submit() {
    const input = { title: title.trim(), body, draft }
    actions.showConfirm({
      tone: 'neutral',
      title: t(draft ? 'project.git.pr.confirmDraft' : 'project.git.pr.confirm'),
      message: input.title,
      confirmLabel: t('project.git.pr.create'),
      onConfirm: () => void (async () => {
        const made = { url: '' }
        if (!(await run('pr', async () => { made.url = (await projectTargetApi.createPr(target, input)).url; onCreated() }))) return
        setOpen(false)
        actions.showNotice({
          title: t('project.git.pr.created'),
          ...(made.url.startsWith('https:') ? { action: { label: t('project.git.pr.open'), onClick: () => window.open(made.url, '_blank', 'noreferrer,noopener') } } : {}),
        })
      })(),
    })
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <Button
        tone="gray"
        height={44}
        fullWidth
        disabled={unpushed || busy || reloading}
        busy={reloading}
        aria-expanded={open}
        aria-controls="project-pr-form"
        aria-describedby={unpushed ? 'project-pr-hint' : undefined}
        onClick={() => {
          if (!open && !title) setTitle(lastSubject)
          setOpen((v) => !v)
        }}
      >
        {t('project.git.pr.create')}
      </Button>
      {unpushed && <div id="project-pr-hint" style={{ ...note, fontSize: 12.5 }}>{t('project.git.pr.pushFirst')}</div>}
      <Collapse open={open && !unpushed} id="project-pr-form">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <input aria-label={t('project.git.pr.title')} placeholder={t('project.git.pr.title')} value={title} maxLength={256} disabled={busy} onChange={(e) => setTitle(e.target.value)} style={field} />
          <textarea aria-label={t('project.git.pr.body')} placeholder={t('project.git.pr.body')} value={body} maxLength={60_000} rows={4} disabled={busy} onChange={(e) => setBody(e.target.value)} style={{ ...field, resize: 'vertical' }} />
          <div className="flex items-center" style={{ gap: 12, minHeight: 44 }}>
            <span aria-hidden style={{ flex: 1, fontSize: 14, color: C.label }}>{t('project.git.pr.asDraft')}</span>
            <Switch className="hit-44" label={t('project.git.pr.asDraft')} on={draft} disabled={busy} onChange={setDraft} />
          </div>
          <Button tone="gray" height={44} fullWidth disabled={!title.trim()} busy={busy} onClick={submit}>
            {t('project.git.pr.create')}
          </Button>
        </div>
      </Collapse>
    </div>
  )
}
