// 프로젝트 패널 「파일」 탭. 두 층이다.
//   트리   폴더를 누를 때마다 그 폴더의 바로 아래 항목만 서버에서 읽는다(홈 폴더나 큰 저장소에서도 빠르다).
//          검색어를 치면 트리 대신 전체 파일 목록에서 바로 찾는다.
//   뷰어   파일을 누르면 패널 안에서 코드를 읽는다. 머리의 뒤로 가기가 트리로 돌아온다.
// 모든 읽기는 서버(/api/files)가 작업 폴더 안의 것만, 비밀 파일은 가려서 준다.
import { useCallback, useEffect, useRef, useState } from 'react'
import { AtSign, ChevronRight, EyeOff, FileCode, FileText, Folder, FolderOpen, RefreshCw, SearchX } from 'lucide-react'
import type { FileTraceResponse } from '@shared/brain'
import type { WorkspaceFileResponse } from '@shared/http'
import type { ProjectTreeEntry } from '@shared/project'
import { C, FONT, R } from '../../design/tokens'
import { api } from '../../lib/api'
import { projectTargetApi, targetKey, type ProjectTarget } from '../../lib/projectTarget'
import { rankFiles } from '../../lib/fileMention'
import { useT } from '../../lib/i18n'
import { codeLanguage, formatBytes, modifiedDirSet, modifiedFileSet } from '../../lib/projectFiles'
import { mentionText, splitPath } from '../../lib/projectChanges'
import { actions } from '../../lib/store'
import { CodeBlock } from '../Markdown'
import { IconButton, Skeleton } from '../ui'
import { PanelFailed, PanelNoSession, PanelState, RowsSkeleton } from './Bits'
import { TraceEntry } from '../TraceEntry'
import { useBrainChrome } from './useBrainChrome'
import type { ProjectChanges } from './useProjectChanges'

const SEARCH_ROWS = 100
const note = { fontSize: 13, lineHeight: 1.45, color: C.label2 } as const
const linkBtn = { minHeight: 44, padding: '0 4px', border: 'none', background: 'transparent', color: C.tint, fontSize: 14, cursor: 'pointer' } as const
const CODE_EXT = /\.(tsx?|jsx?|mjs|cjs|json|css|html?|py|rs|go|java|kt|swift|rb|php|c|h|cpp|sh|sql|ya?ml|toml)$/i

export function ProjectFilesView({ pc, docked, onSendToChat }: { pc: ProjectChanges; docked: boolean; onSendToChat: (text: string, noticeTitle?: string, noticeMsg?: string) => void }) {
  const t = useT()
  const { registerScroller, setBack } = useBrainChrome()
  const [viewPath, setViewPath] = useState<string | null>(null)

  useEffect(() => {
    if (!viewPath) return
    setBack({ label: t('project.tabs.files'), onBack: () => setViewPath(null) })
    return () => setBack(null)
  }, [viewPath, setBack, t])

  return (
    <div
      ref={registerScroller}
      className="flex flex-col"
      style={{ flex: 1, minHeight: 0, overflowY: 'auto', gap: 8, paddingBottom: docked ? 4 : 96 }}
    >
      {!pc.target ? (
        <PanelNoSession Icon={Folder} desc={t('project.files.empty.noSession')} />
      ) : viewPath ? (
        <CodeViewer target={pc.target} path={viewPath} docked={docked} onSendToChat={onSendToChat} />
      ) : (
        <Tree pc={pc} target={pc.target} onOpen={setViewPath} onSendToChat={onSendToChat} />
      )}
    </div>
  )
}

type Node = { entries: ProjectTreeEntry[]; truncated: boolean }
type Row =
  | { type: 'entry'; e: ProjectTreeEntry; depth: number }
  | { type: 'note'; key: string; depth: number; text: string; retry?: string }
  | { type: 'loading'; key: string; depth: number }

function Tree({ pc, target, onOpen, onSendToChat }: { pc: ProjectChanges; target: ProjectTarget; onOpen: (p: string) => void; onSendToChat: (text: string, noticeTitle?: string, noticeMsg?: string) => void }) {
  const t = useT()
  const tKey = targetKey(target)
  const [cache, setCache] = useState<Record<string, Node | 'loading' | 'failed'>>({ '': 'loading' })
  const [open, setOpen] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [all, setAll] = useState<string[] | 'failed' | null>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  // 폴더마다 마지막 요청의 번호. 늦게 온 옛 응답은 버린다.
  const latest = useRef(new Map<string, number>())
  const requestSeq = useRef(0)

  const fetchDir = useCallback((dir: string) => {
    const n = ++requestSeq.current
    latest.current.set(dir, n)
    const current = () => alive.current && latest.current.get(dir) === n
    projectTargetApi.fileTree(target, dir)
      .then((r) => current() && setCache((c) => ({ ...c, [dir]: { entries: r.entries, truncated: r.truncated } })))
      .catch(() => current() && setCache((c) => ({ ...c, [dir]: 'failed' })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tKey])
  const load = (dir: string) => {
    setCache((c) => ({ ...c, [dir]: 'loading' }))
    fetchDir(dir)
  }
  useEffect(() => { fetchDir('') }, [fetchDir]) // 루트는 처음부터 loading으로 시작한다(아래 초기값)

  const searching = query.trim().length > 0
  useEffect(() => {
    if (!searching || all !== null) return
    projectTargetApi.files(target)
      .then((r) => alive.current && setAll(r.files))
      .catch(() => alive.current && setAll('failed'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching, all, tKey])

  const refresh = () => {
    latest.current.clear()
    setCache({})
    setOpen([])
    setAll(null)
    load('')
    void pc.reload()
  }
  const toggle = (dir: string) => {
    if (open.includes(dir)) return setOpen(open.filter((d) => d !== dir))
    setOpen([...open, dir])
    if (!cache[dir] || cache[dir] === 'failed') load(dir)
  }
  const mention = (path: string) => {
    onSendToChat(mentionText(path), t('project.files.mentioned'), path)
  }

  const files = modifiedFileSet(pc.data)
  const dirs = modifiedDirSet(files)

  const root = cache['']
  const rows: Row[] = []
  const walk = (dir: string, depth: number) => {
    const node = cache[dir]
    if (node === 'loading' || node === undefined) return void rows.push({ type: 'loading', key: dir, depth })
    if (node === 'failed') return void rows.push({ type: 'note', key: dir, depth, text: t('project.files.treeFailed'), retry: dir })
    if (node.entries.length === 0) rows.push({ type: 'note', key: dir, depth, text: t('project.files.folderEmpty') })
    for (const e of node.entries) {
      rows.push({ type: 'entry', e, depth })
      if (e.kind === 'dir' && open.includes(e.path)) walk(e.path, depth + 1)
    }
    if (node.truncated) rows.push({ type: 'note', key: `${dir}:cut`, depth, text: t('project.files.truncated') })
  }
  if (!searching) walk('', 0)
  const hits = searching && Array.isArray(all) ? rankFiles(all, query.trim(), SEARCH_ROWS) : []

  return (
    <>
      <div className="flex items-center" style={{ gap: 8, minHeight: 44 }}>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('project.files.filter')}
          aria-label={t('project.files.filter')}
          style={{ flex: 1, minWidth: 0, height: 40, padding: '0 12px', border: 'none', borderRadius: R.field, background: C.fill, color: C.label, fontSize: 15, fontFamily: 'inherit' }}
        />
        <IconButton type="button" label={t('project.refresh')} title={t('project.refresh')} size={36} color={C.label2} lift={false} className="press icon-ghost hit-44" disabled={cache[''] === 'loading'} onClick={refresh}>
          <RefreshCw size={16} className={cache[''] === 'loading' ? 'spin' : undefined} />
        </IconButton>
      </div>

      {searching ? (
        all === null ? <RowsSkeleton />
        : all === 'failed' ? <PanelFailed title={t('project.files.treeFailed')} onRetry={() => setAll(null)} />
        : hits.length === 0 ? <PanelState Icon={SearchX} title={t('fileViewer.empty')} desc={t('project.files.searchHint')} />
        : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, background: C.cell, borderRadius: R.field, overflow: 'hidden' }}>
            {hits.map((p) => {
              const { name, dir } = splitPath(p)
              return (
                <li key={p}>
                  <button type="button" className="press-row" onClick={() => onOpen(p)} style={{ ...rowBtn, padding: '6px 12px' }}>
                    <FileIcon name={name} />
                    <span style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column' }}>
                      <span className="truncate" style={{ fontSize: 14, fontWeight: 500 }}>{name}</span>
                      {dir && <span className="truncate" style={{ fontSize: 12, color: C.label3, fontFamily: FONT.mono }}>{dir}</span>}
                    </span>
                    {files.has(p) && <Dot title={t('project.files.changed')} color={C.attn} />}
                  </button>
                </li>
              )
            })}
          </ul>
        )
      ) : root === undefined || root === 'loading' ? <RowsSkeleton />
      : root === 'failed' ? <PanelFailed title={t('project.files.treeFailed')} onRetry={() => load('')} />
      : root.entries.length === 0 ? <PanelState Icon={FolderOpen} title={t('project.files.folderEmpty')} desc={t('project.files.folderEmptyHint')} />
      : (
        <div role="tree" style={{ background: C.cell, borderRadius: R.field, overflow: 'hidden' }}>
          {rows.map((r) => {
            if (r.type === 'loading') return <div key={`l:${r.key}`} style={{ padding: `8px 12px 8px ${12 + r.depth * 14}px` }}><Skeleton width="60%" height={16} radius={6} /></div>
            if (r.type === 'note') {
              return (
                <div key={`n:${r.key}`} className="flex items-center" style={{ ...note, minHeight: 36, padding: `0 12px 0 ${12 + r.depth * 14}px`, gap: 8 }}>
                  {r.text}
                  {r.retry !== undefined && <button type="button" className="press" style={{ ...linkBtn, minHeight: 36 }} onClick={() => load(r.retry as string)}>{t('project.retry')}</button>}
                </div>
              )
            }
            const { e, depth } = r
            const isDir = e.kind === 'dir'
            const expanded = isDir && open.includes(e.path)
            return (
              <div key={e.path} role="treeitem" aria-expanded={isDir ? expanded : undefined} className="flex items-center" style={{ paddingRight: 6 }}>
                <button
                  type="button"
                  className="press-row"
                  onClick={() => (isDir ? toggle(e.path) : onOpen(e.path))}
                  style={{ ...rowBtn, flex: 1, minWidth: 0, padding: `6px 8px 6px ${12 + depth * 14}px` }}
                >
                  {isDir
                    ? <ChevronRight size={14} className="chev-rot" data-open={expanded ? '1' : undefined} style={{ color: C.label3, flexShrink: 0 }} aria-hidden />
                    : <span style={{ width: 14, flexShrink: 0 }} />}
                  {isDir
                    ? (expanded ? <FolderOpen size={16} aria-hidden style={{ color: C.tint, flexShrink: 0 }} /> : <Folder size={16} aria-hidden style={{ color: C.tint, flexShrink: 0 }} />)
                    : <FileIcon name={e.name} />}
                  <span className="truncate" style={{ minWidth: 0, flex: 1, fontSize: 14, fontWeight: isDir ? 600 : 500 }}>{e.name}</span>
                  {!isDir && e.size !== undefined && <span className="tabular-nums" style={{ flexShrink: 0, fontSize: 12, color: C.label3 }}>{formatBytes(e.size)}</span>}
                  {(isDir ? dirs.has(e.path) : files.has(e.path)) && <Dot title={t('project.files.changed')} color={isDir ? C.label3 : C.attn} />}
                </button>
                {!isDir && (
                  <IconButton type="button" label={t('project.files.mention', { name: e.name })} title={t('project.files.mentionLabel')} size={36} color={C.label2} lift={false} className="press icon-ghost hit-44" onClick={() => mention(e.path)}>
                    <AtSign size={16} />
                  </IconButton>
                )}
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}

const rowBtn = { display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, border: 'none', background: 'transparent', textAlign: 'left', cursor: 'pointer', color: C.label } as const

function FileIcon({ name }: { name: string }) {
  const Icon = CODE_EXT.test(name) ? FileCode : FileText
  return <Icon size={16} aria-hidden style={{ color: C.label2, flexShrink: 0 }} />
}

function Dot({ title, color }: { title: string; color: string }) {
  return <span role="img" aria-label={title} title={title} style={{ flexShrink: 0, width: 7, height: 7, borderRadius: '50%', background: color }} />
}

function CodeViewer({ target, path, docked, onSendToChat }: { target: ProjectTarget; path: string; docked: boolean; onSendToChat: (text: string, noticeTitle?: string, noticeMsg?: string) => void }) {
  const t = useT()
  const tKey = targetKey(target)
  const [res, setRes] = useState<WorkspaceFileResponse | null>(null)
  const [error, setError] = useState<number | 'other' | null>(null)
  const [tries, setTries] = useState(0)
  const [trace, setTrace] = useState(false)

  useEffect(() => {
    let live = true
    projectTargetApi.fileContent(target, path)
      .then((r) => live && setRes(r))
      .catch((e: { status?: number }) => live && setError(e?.status === 404 ? 404 : 'other'))
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tKey, path, tries])

  const text = res?.text ?? ''
  let body
  if (error === 404) body = <PanelState Icon={FileText} title={t('fileViewer.notFound')} />
  else if (error) {
    body = <PanelFailed title={t('fileViewer.failed')} onRetry={() => { setError(null); setTries((n) => n + 1) }} />
  } else if (!res) body = <Skeleton width="100%" height={280} radius={R.field} aria-label={t('brain.loading')} role="status" />
  else if (res.redacted) body = <PanelState Icon={EyeOff} title={t('fileViewer.redacted')} />
  else if (res.binary) body = <PanelState Icon={FileText} title={t('fileViewer.binary')} />
  else {
    body = (
      <>
        {res.truncated && <div style={note}>{t('fileViewer.truncated')}</div>}
        <CodeBlock language={codeLanguage(path, text.length)} code={text} index={0} />
      </>
    )
  }

  return (
    <>
      <div className="truncate" title={path} style={{ fontFamily: FONT.mono, fontVariantLigatures: 'none', fontSize: 13, fontWeight: 600, color: C.label, padding: '4px 4px 0' }}>{path}</div>
      <div className="flex flex-wrap items-center" style={{ columnGap: 12 }}>
        <button
          type="button"
          className="press"
          style={linkBtn}
          onClick={() => onSendToChat(mentionText(path), t('project.files.mentioned'), path)}
        >
          {t('project.files.mentionLabel')}
        </button>
        {target.execId && (
          <button type="button" className="press" style={linkBtn} aria-pressed={trace} onClick={() => setTrace((v) => !v)}>{t('project.files.trace')}</button>
        )}
        <button
          type="button"
          className="press"
          style={linkBtn}
          onClick={() => target.execId
            ? actions.openFileViewer(target.execId, path)
            : target.kind === 'folder' && actions.openFolderFileViewer(target.folderPath, path)}
        >
          {t('project.files.openBig')}
        </button>
      </div>
      {trace && target.execId && <Trace execId={target.execId} path={path} docked={docked} />}
      {body}
    </>
  )
}

/** 이 파일을 고친 같은 프로젝트의 세션들(최신이 위). 하나를 누르면 그 세션의 그 자리로 간다. */
function Trace({ execId, path, docked }: { execId: string; path: string; docked: boolean }) {
  const t = useT()
  const [res, setRes] = useState<FileTraceResponse | null>(null)
  const [failed, setFailed] = useState(false)
  const [tries, setTries] = useState(0)
  useEffect(() => {
    let live = true
    api.reviewTrace(execId, path).then((r) => live && setRes(r)).catch(() => live && setFailed(true))
    return () => { live = false }
  }, [execId, path, tries])

  if (failed) {
    return (
      <div className="flex items-center" style={{ ...note, gap: 8 }}>
        {t('fileViewer.failed')}
        <button type="button" className="press" style={linkBtn} onClick={() => { setFailed(false); setTries((n) => n + 1) }}>{t('project.retry')}</button>
      </div>
    )
  }
  if (!res) return <div role="status" style={note}>{t('fileViewer.traceScanning')}</div>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', background: C.cell, borderRadius: R.field, overflow: 'hidden' }}>
      {res.partial && <div style={{ ...note, padding: '8px 12px' }}>{t('fileViewer.tracePartial')}</div>}
      {res.entries.length === 0 && <div style={{ ...note, color: C.label3, padding: '8px 12px' }}>{t('fileViewer.traceEmpty')}</div>}
      {res.entries.map((e) => (
        <TraceEntry
          key={`${e.sessionId}:${e.seq}`}
          entry={e}
          narrow
          onOpen={(seq) => {
            if (!docked) actions.closeBrain() // 모바일은 프로젝트 화면을 벗어나야 대화가 보인다
            actions.openSessionAt(e.sessionId, seq)
          }}
        />
      ))}
    </div>
  )
}
