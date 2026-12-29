// 프로젝트 패널 「변경」 탭. Git 저장소면 스테이징·되돌리기·커밋까지, 아니면 이 세션이 고친 파일만 보여 준다.
//   변경 데이터는 부모가 useProjectChanges로 읽어 내려 준다(헤더와 한 번만 읽고 나눠 쓴다).
//   세션이 바뀌면 부모가 key를 바꿔 펼침·입력 상태가 함께 초기화된다.
import { useEffect, useState, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronRight, FilePen, GitBranch, Minus, Plus, RefreshCw } from 'lucide-react'
import type { ProjectChangesResponse, ProjectGitFile } from '@shared/project'
import { C, FONT, R } from '../../design/tokens'
import { projectTargetApi, targetKey, type ProjectTarget } from '../../lib/projectTarget'
import { errMsg } from '../../lib/errors'
import { relTime } from '../../lib/format'
import { useT } from '../../lib/i18n'
import {
  DISCARD_ARM_MS,
  RECENT_COMMIT_LIMIT,
  canCommit,
  changeGroups,
  changeKey,
  changedFileCount,
  discardStep,
  isUntracked,
  mentionText,
  splitPath,
  statusBadge,
  suggestStageAll,
  type BadgeTone,
  type ChangeGroupId,
} from '../../lib/projectChanges'
import { handoffMenuState } from '../../lib/handoff'
import { getActiveRemoteId } from '../../lib/remoteTarget'
import { actions, useStoreSelector } from '../../lib/store'
import { executionId } from '../../lib/workspaceRooms'
import { Button, Collapse, IconButton, IconSwap, Spinner } from '../ui'
import { PanelFailed, PanelNoSession, PanelState, RowLine, RowsSkeleton } from './Bits'
import { DiffCommentBar } from '../CommentableDiff'
import { ProjectDiff } from './ProjectDiff'
import { ProjectGitRemote } from './ProjectGitRemote'
import { useBrainChrome } from './useBrainChrome'
import type { ProjectChanges } from './useProjectChanges'

const TONE: Record<BadgeTone, { fg: string; bg: string }> = {
  attn: { fg: C.attn, bg: C.attnSoft },
  ok: { fg: C.ok, bg: C.okSoft },
  del: { fg: C.del, bg: C.delSoft },
  tint: { fg: C.label2, bg: C.fill },
}

const note = { fontSize: 13, lineHeight: 1.45, color: C.label2 } as const
const linkBtn = { minHeight: 44, padding: '0 4px', border: 'none', background: 'transparent', color: C.tint, fontSize: 14, cursor: 'pointer' } as const

export function ProjectChangesView({ pc, docked, onSendToChat }: { pc: ProjectChanges; docked: boolean; onSendToChat: (text: string, noticeTitle?: string, noticeMsg?: string) => void }) {
  const t = useT()
  const { registerScroller } = useBrainChrome()
  const { data } = pc
  return (
    <div
      ref={registerScroller}
      className="flex flex-col"
      style={{ flex: 1, minHeight: 0, overflowY: 'auto', gap: 12, paddingBottom: docked ? 4 : 96 }}
    >
      {!pc.target ? (
        <PanelNoSession Icon={GitBranch} desc={t('project.empty.noSession')} />
      ) : !data ? (
        pc.failed ? (
          <PanelFailed title={t('project.loadFailed')} busy={pc.loading} onRetry={() => void pc.reload()} />
        ) : (
          <RowsSkeleton field />
        )
      ) : (
        <Loaded pc={pc} data={data} target={pc.target} onSendToChat={onSendToChat} />
      )}
    </div>
  )
}

function Loaded({ pc, data, target, onSendToChat }: { pc: ProjectChanges; data: ProjectChangesResponse; target: ProjectTarget; onSendToChat: (text: string, noticeTitle?: string, noticeMsg?: string) => void }) {
  const t = useT()
  const [open, setOpen] = useState<string[]>([])
  const [pending, setPending] = useState<string[]>([])
  const [armed, setArmed] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [recentOpen, setRecentOpen] = useState(false)
  const [refresh, setRefresh] = useState(0)

  // 되돌리기 확인은 몇 초 뒤 저절로 취소된다.
  useEffect(() => {
    if (!armed) return
    const timer = setTimeout(() => setArmed(null), DISCARD_ARM_MS)
    return () => clearTimeout(timer)
  }, [armed])

  const toggle = (key: string) => {
    setOpen((cur) => (cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]))
    setArmed(null)
  }
  const notify = (title: string) => actions.showNotice({ title })

  /** 같은 키의 동작이 끝나기 전에는 다시 못 누른다. 실패하면 서버 오류 문구를 알림으로 띄운다. */
  async function run(key: string, fn: () => Promise<unknown>): Promise<boolean> {
    if (pending.includes(key)) return false
    setPending((p) => [...p, key])
    try {
      await fn()
      await pc.reload()
      return true
    } catch (e) {
      notify(errMsg(e))
      return false
    } finally {
      setPending((p) => p.filter((k) => k !== key))
    }
  }

  const committing = pending.includes('commit')
  const bulkBusy = pending.some((k) => k.startsWith('bulk:'))

  async function commit() {
    if (!canCommit(message, data.staged.length, committing)) return
    const text = message.trim()
    const done: { hash?: string } = {}
    const ok = await run('commit', async () => { done.hash = (await projectTargetApi.commit(target, text)).commitHash })
    if (!ok) return
    setMessage('')
    actions.showNotice({ title: t('project.commit.done'), message: done.hash?.slice(0, 7) })
  }

  const groups = changeGroups(data)
  const total = changedFileCount(data)
  const commentScope = `changes:${getActiveRemoteId() ?? ''}:${targetKey(target)}` // 두 서버에 같은 폴더 경로가 있어도 지적이 섞이지 않게
  const rowProps = { target, commentScope, rev: pc.rev, open, armed, pending, bulkBusy, onSendToChat }

  return (
    <>
      <div className="flex items-center" style={{ gap: 8, minHeight: 44 }}>
        <div className="tabular-nums" style={{ ...note, flex: 1, minWidth: 0 }}>
          {data.isGit
            ? (data.ahead || data.behind)
              ? t('project.aheadBehind', { ahead: data.ahead ?? 0, behind: data.behind ?? 0 })
              : total > 0 && t('project.changeCount', { n: total })
            : data.sessionFiles.length > 0 && t('project.nonGit.note')}
        </div>
        <IconButton
          type="button"
          label={t('project.refresh')}
          title={t('project.refresh')}
          size={36}
          color={C.label2}
          lift={false}
          className="press icon-ghost hit-44"
          disabled={pc.loading}
          onClick={() => { setRefresh((n) => n + 1); void pc.reload() }}
        >
          <RefreshCw size={16} className={pc.loading ? 'spin' : undefined} />
        </IconButton>
      </div>
      {(total > 0 || data.sessionFiles.length > 0) && <ReviewButton execId={target.execId} />}
      {pc.failed && <div style={{ ...note, color: C.attn }}>{t('project.staleFailed')}</div>}
      {/* 긴 diff를 읽는 동안에도 보이게 위에 붙인다. */}
      <DiffCommentBar scope={commentScope} style={{ position: 'sticky', top: 0, zIndex: 2 }} onFill={(text) => onSendToChat(text, t('stream.diffComment.filled'))} />
      {data.isGit && (
        <ProjectGitRemote
          pc={pc}
          target={target}
          refresh={refresh}
          clean={total === 0}
          lastSubject={data.recentCommits[0]?.subject ?? ''}
          pending={pending}
          run={run}
          onSendToChat={onSendToChat}
        />
      )}

      {data.isGit ? (
        <>
          {total > 0 ? (
            <>
              <CommitBox
                message={message}
                onMessage={setMessage}
                stagedCount={data.staged.length}
                committing={committing}
                hasCommitHooks={data.hasCommitHooks}
                onCommit={() => void commit()}
                quickStage={suggestStageAll(data) && (
                  <Button
                    tone="gray"
                    height={44}
                    disabled={bulkBusy}
                    busy={pending.includes('bulk:all')}
                    onClick={() => void run('bulk:all', () => projectTargetApi.stage(target, { all: true }))}
                  >
                    {t('project.commit.stageAllQuick')}
                  </Button>
                )}
              />
              {groups.map((g) => (
                <section key={g.id} aria-label={t(`project.group.${g.id}`)}>
                  <div className="flex items-center" style={{ gap: 8, minHeight: 44, padding: '0 4px' }}>
                    <h3 style={{ margin: 0, flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600, color: C.label2 }}>
                      {t(`project.group.${g.id}`)}
                      <span className="tabular-nums" style={{ marginLeft: 6, color: C.label3, fontWeight: 500 }}>{g.files.length}</span>
                    </h3>
                    <button
                      type="button"
                      className="press"
                      disabled={bulkBusy}
                      aria-busy={pending.includes(`bulk:${g.id}`) || undefined}
                      style={{ ...linkBtn, display: 'inline-flex', alignItems: 'center', gap: 6, opacity: bulkBusy ? 0.5 : 1, ...(pending.includes(`bulk:${g.id}`) && { cursor: 'default' }) }}
                      onClick={() => void run(`bulk:${g.id}`, () => g.id === 'staged'
                        ? projectTargetApi.unstage(target, { all: true })
                        : projectTargetApi.stage(target, { paths: g.files.map((f) => f.path) }))}
                    >
                      {pending.includes(`bulk:${g.id}`) && <Spinner size={12} thickness={2} />}
                      {g.id === 'staged' ? t('project.group.unstageAll') : t('project.group.stageAll')}
                    </button>
                  </div>
                  <div style={{ background: C.cell, borderRadius: R.field, overflow: 'hidden' }}>
                    {g.files.map((f, i) => (
                      <FileRow
                        key={changeKey(g.id, f.path)}
                        {...rowProps}
                        index={i}
                        group={g.id}
                        file={f}
                        onToggle={toggle}
                        onArm={setArmed}
                        run={run}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </>
          ) : (
            <PanelState Icon={Check} title={t('project.empty.noChanges')} desc={t('project.empty.noChangesHint')} />
          )}
          <RecentCommits commits={data.recentCommits} open={recentOpen} onToggle={() => setRecentOpen((v) => !v)} />
        </>
      ) : data.sessionFiles.length === 0 ? (
        <PanelState Icon={FilePen} title={t('project.nonGit.empty')} desc={t('project.nonGit.note')} />
      ) : (
        <div style={{ background: C.cell, borderRadius: R.field, overflow: 'hidden' }}>
          {data.sessionFiles.map((f, i) => (
            <FileRow
              key={f.path}
              {...rowProps}
              index={i}
              group="unstaged"
              file={{ path: f.path, status: 'M', staged: false }}
              plain
              onToggle={toggle}
              onArm={setArmed}
              run={run}
            />
          ))}
        </div>
      )}
    </>
  )
}

/** 이 세션의 변경을 다른 AI에게 검토 맡긴다. 일하는 중이면 이유와 함께 막는다(세션 메뉴의 검토 요청과 같은 조건). */
function ReviewButton({ execId }: { execId: string | null }) {
  const t = useT()
  const room = useStoreSelector((s) => s.rooms.find((r) => executionId(r) === execId))
  if (!execId || !room || handoffMenuState(room).kind === 'hidden') return null
  const busy = room.attention === 'running' || room.attention === 'waiting' || room.attention === 'background'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <Button tone="gray" height={44} fullWidth disabled={busy} aria-describedby={busy ? 'project-review-busy' : undefined} onClick={() => actions.openReview(execId)}>
        {t('handoff.review.changesButton')}
      </Button>
      {busy && <div id="project-review-busy" style={{ ...note, fontSize: 12.5 }}>{t('handoff.review.busy')}</div>}
    </div>
  )
}

function CommitBox({ message, onMessage, stagedCount, committing, hasCommitHooks, onCommit, quickStage }: {
  message: string
  onMessage: (v: string) => void
  stagedCount: number
  committing: boolean
  hasCommitHooks?: boolean
  onCommit: () => void
  quickStage: ReactNode
}) {
  const t = useT()
  const ready = canCommit(message, stagedCount, committing)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="flex items-center" style={{ gap: 8 }}>
        <input
          aria-label={t('project.commit.label')}
          aria-describedby={[stagedCount === 0 && 'project-commit-hint', hasCommitHooks && 'project-commit-hooks'].filter(Boolean).join(' ') || undefined}
          placeholder={t('project.commit.placeholder')}
          value={message}
          disabled={committing}
          maxLength={200}
          onChange={(e) => onMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              onCommit()
            }
          }}
          style={{ flex: 1, minWidth: 0, height: 44, padding: '0 12px', border: 'none', borderRadius: R.field, background: C.fill, color: C.label, fontSize: 15, fontFamily: 'inherit' }}
        />
        <Button tone="primary" height={44} disabled={!ready} busy={committing} onClick={onCommit}>
          {t('project.commit.button')}
        </Button>
      </div>
      {stagedCount === 0 && (
        <div id="project-commit-hint" style={{ ...note, fontSize: 12.5, color: C.label3 }}>{t('project.commit.needStage')}</div>
      )}
      {hasCommitHooks && (
        <div id="project-commit-hooks" style={{ ...note, fontSize: 12.5, color: C.label2 }}>{t('project.commit.hooksSkipped')}</div>
      )}
      {quickStage && <div style={{ display: 'flex' }}>{quickStage}</div>}
    </div>
  )
}

function FileRow({ target, commentScope, rev, open, armed, pending, bulkBusy, index, group, file, plain, onToggle, onArm, run, onSendToChat }: {
  target: ProjectTarget
  commentScope: string
  rev: number
  open: string[]
  armed: string | null
  pending: string[]
  bulkBusy: boolean
  index: number
  group: ChangeGroupId
  file: ProjectGitFile
  /** Git 밖 폴더의 세션 기록 행. 상태 배지와 스테이징, 되돌리기를 그리지 않는다. */
  plain?: boolean
  onToggle: (key: string) => void
  onArm: (key: string | null) => void
  run: (key: string, fn: () => Promise<unknown>) => Promise<boolean>
  onSendToChat: (text: string, noticeTitle?: string, noticeMsg?: string) => void
}) {
  const t = useT()
  const key = changeKey(group, file.path)
  const expanded = open.includes(key)
  // 되돌리기는 키를 따로 둔다. 스테이징 중에 되돌리기 단추까지 돌지 않게 한다.
  const discardKey = `discard:${key}`
  const discarding = pending.includes(discardKey)
  const busy = bulkBusy || pending.includes(key) || discarding
  const { name, dir } = splitPath(file.path)
  const badge = statusBadge(file.status)
  const tone = TONE[badge.tone]
  const staged = group === 'staged'
  const stats = file.additions || file.deletions
  const untracked = isUntracked(file)
  const body = `project-row-${index}-${group}`

  return (
    <div>
      <RowLine index={index} />
      <div className="flex items-center" style={{ gap: 4, paddingRight: 6 }}>
        <button
          type="button"
          className="press-row"
          aria-expanded={expanded}
          aria-controls={body}
          onClick={() => onToggle(key)}
          style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, padding: '8px 8px 8px 12px', border: 'none', background: 'transparent', textAlign: 'left', cursor: 'pointer', color: C.label }}
        >
          <ChevronRight size={16} aria-hidden className="chev-rot" data-open={expanded ? '1' : undefined} style={{ flexShrink: 0, color: C.label3 }} />
          {!plain && (
            <span
              role="img"
              aria-label={t(badge.labelKey)}
              style={{ flexShrink: 0, width: 22, height: 22, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: 6, background: tone.bg, color: tone.fg, fontSize: 12, fontWeight: 700, fontFamily: FONT.mono }}
            >
              {badge.letter}
            </span>
          )}
          <span style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
            <span className="truncate" style={{ fontSize: 14, fontWeight: 500 }}>{name}</span>
            {dir && <span className="truncate" style={{ fontSize: 12, color: C.label3, fontFamily: FONT.mono, fontVariantLigatures: 'none' }}>{dir}</span>}
          </span>
          {!!stats && (
            <span className="tabular-nums" aria-label={t('project.row.stats', { a: file.additions ?? 0, d: file.deletions ?? 0 })} style={{ flexShrink: 0, fontSize: 12, display: 'flex', gap: 6 }}>
              <span style={{ color: C.ok }}>+{file.additions ?? 0}</span>
              <span style={{ color: C.del }}>-{file.deletions ?? 0}</span>
            </span>
          )}
        </button>
        {!plain && (
          <IconButton
            type="button"
            label={t(staged ? 'project.row.unstage' : 'project.row.stage', { name })}
            title={t(staged ? 'project.row.unstage' : 'project.row.stage', { name })}
            size={36}
            color={C.label2}
            lift={false}
            disabled={busy}
            busy={pending.includes(key)}
            className="press icon-ghost hit-44"
            onClick={() => void run(key, () => staged
              ? projectTargetApi.unstage(target, { paths: [file.path] })
              : projectTargetApi.stage(target, { paths: [file.path] }))}
          >
            <IconSwap on={staged} off={<Plus size={16} />}><Minus size={16} /></IconSwap>
          </IconButton>
        )}
      </div>
      <Collapse open={expanded} id={body}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '0 14px 8px' }}>
          <div className="flex flex-wrap items-center" style={{ columnGap: 12, rowGap: 0 }}>
            <button
              type="button"
              className="press"
              style={linkBtn}
              onClick={() => target.execId
                ? actions.openFileViewer(target.execId, file.path)
                : target.kind === 'folder' && actions.openFolderFileViewer(target.folderPath, file.path)}
            >
              {t('project.row.openFile')}
            </button>
            <button
              type="button"
              className="press"
              style={linkBtn}
              onClick={() => onSendToChat(mentionText(file.path), t('project.files.mentioned'), file.path)}
            >
              {t('project.row.instruct')}
            </button>
            {!plain && !staged && armed !== key && (
              <button type="button" className="press" style={{ ...linkBtn, color: C.del, display: 'inline-flex', alignItems: 'center', gap: 6, ...(discarding && { cursor: 'default' }) }} disabled={busy} aria-busy={discarding || undefined} onClick={() => onArm(discardStep(armed, key).armed)}>
                {discarding && <Spinner size={12} thickness={2} />}
                {t('project.row.discard')}
              </button>
            )}
          </div>
          {!plain && !staged && armed === key && (
            <div role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderRadius: R.field, background: C.delSoft }}>
              <div style={{ ...note, color: C.del }}>{t(untracked ? 'project.row.discardWarnUntracked' : 'project.row.discardWarn')}</div>
              <div className="flex" style={{ gap: 8 }}>
                <Button
                  tone="danger"
                  height={44}
                  disabled={busy}
                  onClick={() => {
                    if (!discardStep(armed, key).run) return
                    onArm(null)
                    void run(discardKey, () => projectTargetApi.discard(target, { path: file.path, untracked }))
                  }}
                >
                  {t('project.row.discardConfirm')}
                </Button>
                <Button tone="gray" height={44} onClick={() => onArm(null)}>{t('project.row.discardCancel')}</Button>
              </div>
            </div>
          )}
        </div>
        <ProjectDiff target={target} path={file.path} staged={staged} rev={rev} scope={commentScope} />
      </Collapse>
    </div>
  )
}

function RecentCommits({ commits, open, onToggle }: { commits: ProjectChangesResponse['recentCommits']; open: boolean; onToggle: () => void }) {
  const t = useT()
  return (
    <section>
      <button
        type="button"
        className="press-row flex items-center"
        aria-expanded={open}
        aria-controls="project-recent"
        onClick={onToggle}
        style={{ gap: 6, width: '100%', minHeight: 44, padding: '0 4px', border: 'none', background: 'transparent', color: C.label2, fontSize: 13, fontWeight: 600, cursor: 'pointer', textAlign: 'left' }}
      >
        <ChevronDown size={16} aria-hidden className="chev-flip" data-open={open ? '1' : undefined} />
        {t('project.recent.title')}
      </button>
      <Collapse open={open} id="project-recent">
        {commits.length === 0 ? (
          <div style={{ ...note, padding: '4px 4px 12px' }}>{t('project.recent.empty')}</div>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, background: C.cell, borderRadius: R.field, overflow: 'hidden' }}>
            {commits.slice(0, RECENT_COMMIT_LIMIT).map((c, i) => (
              <li key={c.hash}>
                <RowLine index={i} />
                <div className="flex items-baseline" style={{ gap: 8, minHeight: 44, padding: '10px 12px' }}>
                  <span style={{ flexShrink: 0, fontSize: 12, color: C.tint, fontFamily: FONT.mono }}>{c.shortHash}</span>
                  <span className="truncate" style={{ flex: 1, minWidth: 0, fontSize: 14, color: C.label }}>{c.subject}</span>
                  <span style={{ flexShrink: 0, fontSize: 12, color: C.label3 }}>{relTime(c.at)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Collapse>
    </section>
  )
}
