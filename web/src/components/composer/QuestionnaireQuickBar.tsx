import { ClipboardList } from 'lucide-react'
import { C, R } from '../../design/tokens'
import { useT } from '../../lib/i18n'
import { Button } from '../ui'
import { shouldShowQnQuickBar, useQnFooterVisible, useQnSnapshot } from '../../lib/questionnaireQuickBar'

// 질문지 전송 퀵바 — 질문지 카드의 전송 줄이 화면 밖으로 밀렸을 때만 입력창 위에 뜨는 유리 알약.
//   카드의 전송 줄이 이미 보이면 뜨지 않는다. 같은 전송 버튼이 한 화면에 두 벌 있으면 헷갈린다.
export function QuestionnaireQuickBar({ id, isNarrow }: { id: string; isNarrow: boolean }) {
  const t = useT()
  const snap = useQnSnapshot(id)
  const footerShown = useQnFooterVisible(id)
  if (!snap || !shouldShowQnQuickBar(snap, footerShown)) return null
  const summary = snap.failed ? t('session.questionnaire.sendFailed') : `${t('session.questionnaire.progress', { done: snap.done, total: snap.total })} · ${snap.statusText}`
  return (
    <div className="glass flex items-center card-in" style={{ gap: 9, padding: '6px 6px 6px 14px', borderRadius: R.full }}>
      <button
        type="button"
        onClick={snap.scrollToCard}
        className="press-dim flex items-center min-w-0"
        style={{ flex: 1, gap: 9, background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', padding: 0, minHeight: isNarrow ? 44 : 34 }}
      >
        <ClipboardList size={16} style={{ color: C.attn, flexShrink: 0 }} />
        <span className="truncate" style={{ minWidth: 0, fontSize: 13, color: snap.failed ? C.del : C.label2 }} title={summary}>
          {summary}
        </span>
      </button>
      <Button
        tone="primary"
        onClick={snap.submit}
        height={isNarrow ? 44 : 34}
        paddingX={16}
        fontSize={13}
        disabled={snap.busy}
        aria-busy={snap.busy}
        style={{ flexShrink: 0 }}
      >
        {snap.busy ? t('session.questionnaire.sending') : snap.asIs ? t('session.questionnaire.sendAsIs') : t('session.questionnaire.sendRecommended')}
      </Button>
    </div>
  )
}
