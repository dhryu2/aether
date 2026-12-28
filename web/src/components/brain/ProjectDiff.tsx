// 변경 파일 한 줄 아래에 펼치는 diff 본문. 펼칠 때 마운트되어 서버에서 불러온다.
//   rev가 바뀌면(목록을 다시 읽으면) 받아 둔 내용을 지우지 않고 조용히 다시 불러와 깜빡임이 없다.
//   비밀 파일 가림, 바이너리, 잘림 표시는 UnifiedDiff가 맡는다.
import { useEffect, useState } from 'react'
import type { MutationPreview } from '../../lib/types'
import { C } from '../../design/tokens'
import { projectTargetApi, targetKey, type ProjectTarget } from '../../lib/projectTarget'
import { useT } from '../../lib/i18n'
import { Button, Skeleton, Spinner } from '../ui'
import { CommentableDiff } from '../CommentableDiff'

const note = { fontSize: 13, lineHeight: 1.45, color: C.label2 } as const

export function ProjectDiff({ target, path, staged, rev, scope }: {
  target: ProjectTarget
  path: string
  staged: boolean
  rev: number
  /** 줄 지적을 모으는 자리. */
  scope: string
}) {
  return (
    <FileDiff
      load={() => projectTargetApi.diff(target, path, staged)}
      loadKey={`${targetKey(target)}\n${path}\n${staged}\n${rev}`}
      scope={scope}
      path={path}
      part={staged ? 'staged' : 'unstaged'}
      sourceNotes={{ record: 'project.diff.fromRecord' }}
    />
  )
}

/** 파일 하나의 변경 내용을 읽어 그린다. loadKey가 바뀌면 다시 읽는다. 턴 영수증도 쓴다. */
export function FileDiff({ load, loadKey, scope, path, part, sourceNotes = {} }: {
  load: () => Promise<{ source: string; edits: MutationPreview[] }>
  loadKey: string
  scope: string
  path: string
  part: string
  /** 내용의 출처를 알려야 할 때의 안내 문구. */
  sourceNotes?: Record<string, string>
}) {
  const t = useT()
  const [res, setRes] = useState<{ source: string; edits: MutationPreview[] } | null>(null)
  const [failed, setFailed] = useState(false)
  const [tries, setTries] = useState(0)
  const [slow, setSlow] = useState(false)
  const [retrying, setRetrying] = useState(false)

  useEffect(() => {
    let alive = true
    // 빠른 응답은 뼈대가 깜빡이지 않게 180ms 뒤에야 보인다.
    const timer = setTimeout(() => alive && setSlow(true), 180)
    load()
      .then((r) => { if (alive) { setRes(r); setFailed(false) } })
      .catch(() => { if (alive) setFailed(true) })
      .finally(() => { if (alive) setRetrying(false) })
    return () => { alive = false; clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadKey, tries])

  const edits = res?.edits ?? []
  const sourceNote = res && edits.length > 0 ? sourceNotes[res.source] : undefined
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '0 14px 12px' }}>
      {!res && !failed && slow && (
        <div role="status" aria-label={t('brain.loading')} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Skeleton width="100%" height={18} radius={6} />
          <Skeleton width="80%" height={18} radius={6} />
        </div>
      )}
      {res && retrying && (
        <div role="status" className="flex items-center" style={{ ...note, gap: 8 }}>
          <Spinner size={13} thickness={2} />
          {t('brain.loading')}
        </div>
      )}
      {failed && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8 }}>
          <div style={note}>{t('project.diff.failed')}</div>
          <Button tone="gray" height={44} onClick={() => { setFailed(false); setRetrying(true); setTries((n) => n + 1) }}>{t('project.retry')}</Button>
        </div>
      )}
      {res && edits.length === 0 && <div style={note}>{t('project.diff.none')}</div>}
      {sourceNote && <div style={note}>{t(sourceNote)}</div>}
      {edits.some((m) => m.hunks?.length) && <div style={{ ...note, color: C.label3 }}>{t('stream.diffComment.hint')}</div>}
      {edits.map((m, i) => (
        <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {edits.length > 1 && (
            <div className="tabular-nums" style={{ fontSize: 12.5, color: C.label3 }}>{t('project.diff.part', { n: i + 1, total: edits.length })}</div>
          )}
          <CommentableDiff m={m} scope={scope} path={path} part={`${part}:${i}`} />
        </div>
      ))}
    </div>
  )
}
