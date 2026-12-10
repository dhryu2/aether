// 정리된 세션(원본은 지우고 검색 글자만 남긴 보관 세션)의 대화를 읽기 전용으로 여는 창.
//   글 읽기는 지운 세션을 보는 화면(DeletedSessionView)을 그대로 쓴다.
import { actions, useStore } from '../../lib/store'
import { useT } from '../../lib/i18n'
import { Z } from '../../design/tokens'
import type { CompactedSession, SearchHit } from '../../lib/brain'
import { ModalCard, ModalShell } from '../ui'
import { useModalFrame } from '../ui/useModalFrame'
import { DeletedSessionView } from './DeletedSessionView'

/**
 * 검색 결과를 누른 것처럼 꾸민 가짜 항목. 누른 줄 id를 끝으로 잡으면 DeletedSessionView가 "그 앞 100줄"을 먼저 읽어
 * 세션의 마지막 대화부터 보이고, 「이전 내용 더 보기」로 거슬러 올라간다.
 */
function asHit(c: CompactedSession): SearchHit {
  return {
    id: Number.MAX_SAFE_INTEGER - 1,
    sessionId: c.id,
    seq: 0,
    part: 0,
    role: 'user',
    ts: c.lastActivityAt,
    snippet: '',
    session: { displayName: c.displayName, cwd: c.cwd, model: c.model, createdAt: c.createdAt },
    deleted: true,
  }
}

function Body({ view }: { view: CompactedSession }) {
  const t = useT()
  const { titleId } = useModalFrame()
  return (
    <>
      <h2 id={titleId} className="brain-sr">{t('nav.sidebar.compactedReadOnly')}</h2>
      <div className="scroll-area" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '16px 20px 20px' }}>
        <DeletedSessionView key={view.id} hit={asHit(view)} onBack={actions.closeCompacted} backLabel={t('common.close')} />
      </div>
    </>
  )
}

export function CompactedSessionModal() {
  const view = useStore().compactedView
  if (!view) return null
  return (
    <ModalShell onClose={actions.closeCompacted} zIndex={Z.root.search}>
      <ModalCard variant="palette" maxWidth={640} data-window="compacted">
        <Body view={view} />
      </ModalCard>
    </ModalShell>
  )
}
