// 줄 지적을 모으는 diff와, 모은 지적을 입력창에 채우는 막대. 프로젝트 패널의 「변경」과 턴 영수증이 함께 쓴다.
//   scope가 같은 diff들의 지적은 한데 모여 한 번에 채워진다.
import { useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { MessageSquare } from 'lucide-react'
import type { MutationPreview } from '../lib/types'
import { clearDiffComments, diffComments, formatDiffComments, removeDiffComment, saveDiffComment, subscribeDiffComments } from '../lib/diffComments'
import { DISCARD_ARM_MS } from '../lib/projectChanges'
import { useStoreSelector } from '../lib/store'
import { useT } from '../lib/i18n'
import { C, R } from '../design/tokens'
import { Button } from './ui'
import { UnifiedDiff } from './UnifiedDiff'

const useComments = (scope: string) => useSyncExternalStore(subscribeDiffComments, () => diffComments(scope))

export function CommentableDiff({ m, scope, path, part }: { m: MutationPreview; scope: string; path: string; part: string }) {
  const all = useComments(scope)
  return (
    <UnifiedDiff
      m={m}
      at={{ path, part }}
      comments={all.filter((c) => c.path === path && c.part === part)}
      onAddComment={(line, text) => saveDiffComment(scope, line, text)}
      onRemoveComment={(id) => removeDiffComment(scope, id)}
    />
  )
}

/** 지적이 하나라도 있을 때만 보인다. onFill은 글을 입력창에 넣는다(보내지는 않는다). */
export function DiffCommentBar({ scope, onFill, style }: { scope: string; onFill: (text: string) => void; style?: CSSProperties }) {
  const t = useT()
  const narrow = useStoreSelector((s) => s.isNarrow)
  const list = useComments(scope)
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const timer = setTimeout(() => setArmed(false), DISCARD_ARM_MS)
    return () => clearTimeout(timer)
  }, [armed])
  if (!list.length) return null
  const height = narrow ? 44 : 36
  return (
    <div className="flex flex-wrap items-center" style={{ gap: 8, padding: 8, borderRadius: R.field, background: C.cell, border: `0.5px solid ${C.sep}`, ...style }}>
      <Button
        tone="primary"
        height={height}
        paddingX={14}
        onClick={() => {
          onFill(formatDiffComments(list, t))
          clearDiffComments(scope)
        }}
      >
        <MessageSquare size={15} aria-hidden />
        <span className="tabular-nums">
          {list.length === 1 ? t('stream.diffComment.fillOne') : t('stream.diffComment.fill', { n: list.length })}
        </span>
      </Button>
      <Button tone="gray" height={height} paddingX={14} style={armed ? { color: C.del } : undefined} onClick={() => (armed ? clearDiffComments(scope) : setArmed(true))}>
        {t(armed ? 'stream.diffComment.clearConfirm' : 'stream.diffComment.clear')}
      </Button>
    </div>
  )
}
