// 변경 파일 한 줄 아래에 펼치는 diff 본문. 펼칠 때 마운트되어 서버에서 불러온다.
//   rev가 바뀌면(목록을 다시 읽으면) 받아 둔 내용을 지우지 않고 조용히 다시 불러와 깜빡임이 없다.
//   비밀 파일 가림, 바이너리, 잘림 표시는 UnifiedDiff가 맡는다.
import { useEffect, useState } from 'react'
import type { ProjectFileDiffResponse } from '@shared/project'
import { C } from '../../design/tokens'
import { projectTargetApi, targetKey, type ProjectTarget } from '../../lib/projectTarget'
import { useT } from '../../lib/i18n'
import { Button, Skeleton } from '../ui'
import { UnifiedDiff } from '../UnifiedDiff'

const note = { fontSize: 13, lineHeight: 1.45, color: C.label2 } as const

export function ProjectDiff({ target, path, staged, rev }: {
  target: ProjectTarget
  path: string
  staged: boolean
  rev: number
}) {
  const t = useT()
  const key = targetKey(target)
  const [res, setRes] = useState<ProjectFileDiffResponse | null>(null)
  const [failed, setFailed] = useState(false)
  const [tries, setTries] = useState(0)
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    let alive = true
    // 빠른 응답은 뼈대가 깜빡이지 않게 180ms 뒤에야 보인다.
    const timer = setTimeout(() => alive && setSlow(true), 180)
    projectTargetApi.diff(target, path, staged)
      .then((r) => { if (alive) { setRes(r); setFailed(false) } })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false; clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, path, staged, rev, tries])

  const edits = res?.edits ?? []
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '0 14px 12px' }}>
      {!res && !failed && slow && (
        <div role="status" aria-label={t('brain.loading')} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Skeleton width="100%" height={18} radius={6} />
          <Skeleton width="80%" height={18} radius={6} />
        </div>
      )}
      {failed && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8 }}>
          <div style={note}>{t('project.diff.failed')}</div>
          <Button tone="gray" height={44} onClick={() => { setFailed(false); setTries((n) => n + 1) }}>{t('project.retry')}</Button>
        </div>
      )}
      {res && edits.length === 0 && <div style={note}>{t('project.diff.none')}</div>}
      {res?.source === 'record' && edits.length > 0 && <div style={note}>{t('project.diff.fromRecord')}</div>}
      {edits.map((m, i) => (
        <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {edits.length > 1 && (
            <div className="tabular-nums" style={{ fontSize: 12.5, color: C.label3 }}>{t('project.diff.part', { n: i + 1, total: edits.length })}</div>
          )}
          <UnifiedDiff m={m} />
        </div>
      ))}
    </div>
  )
}
