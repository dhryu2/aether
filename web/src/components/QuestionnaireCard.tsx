// 브리프 질문지 카드 — 추천이 미리 채워진 검토지.
//   접힌 줄(번호·질문 전체 문장·지금 답·「추천」/「바꿈」/「답 필요」 글자)을 훑어보고 바꿀 줄만 펼친다. 한 번에 한 줄만 펼친다.
//   아래 줄은 카드 맨 아래의 구분 푸터이고, 화면 밖으로 밀리면 입력창 위 퀵바가 대신 보낸다. 글 입력 칸의 Enter는 카드를 보내지 않는다.
//   보낸 뒤나 채팅으로 이어간 뒤에는 모든 줄이 접힌 읽기 전용이다.
//   바깥 면은 `stream/ActionCard`, 선택지 묶음은 지금 `QuestionCard`의 `choice-group`·`choice-row`·`Mark`를 같이 쓴다.
import { useEffect, useRef, useState, type Ref, type TextareaHTMLAttributes } from 'react'
import { Check, ChevronDown, ClipboardList, TriangleAlert } from 'lucide-react'
import type { QuestionnaireQuestion } from '../lib/types'
import {
  answerMessageId,
  buildAnswers,
  cardView,
  clearAnswer,
  draftFromAnswer,
  initialDrafts,
  isProblem,
  pickOption,
  setCustom,
  swallowEnter,
  type Draft,
  type Drafts,
  type QuestionnaireState,
  type RowStatus,
} from '../lib/questionnaire'
import { actions, useStore } from '../lib/store'
import { useT } from '../lib/i18n'
import { C, R } from '../design/tokens'
import { clearQnSnapshot, scrollToCardEl, setQnSnapshot, useReportQnFooter } from '../lib/questionnaireQuickBar'
import { Button } from './ui'
import { Mark } from './QuestionCard'
import { AutoGrowInput } from './AutoGrowInput'
import { DecisionNoteButton } from './DecisionNoteButton'
import { ActionCard, ActionCardFooter, ActionCardHeader, ActionCardTitle } from './stream/ActionCard'

/**
 * 질문지 id별로 고른 답과 마지막으로 보낸 식별자를 기억한다. 대화 창이 보이는 구간만 그리므로 카드가 화면 밖으로 나가면
 * 컴포넌트가 사라지는데, 그때 사람이 바꾼 답이 날아가면 안 된다. 식별자는 보내기 실패 뒤 같은 답을 다시 보낼 때 쓴다.
 */
const memory = new Map<string, { drafts: Drafts; sent: { id: string; key: string } | null }>()

const NO_DRAFT: Draft = { chosen: [], custom: '', note: '' }
const MAX_TEXT = 1000

const TAG_KEY: Record<RowStatus, string> = {
  recommended: 'session.questionnaire.tagRecommended',
  changed: 'session.questionnaire.tagChanged',
  needed: 'session.questionnaire.tagNeeded',
  checked: '', // 확인 항목은 고른 단추가 상태를 보여 주므로 표시를 붙이지 않는다.
}
// 글자가 뜻을 나르고 색은 거든다(색만으로 추천을 나타내지 않는다).
const TAG_COLOR: Record<RowStatus, string> = { recommended: C.label2, changed: C.label, needed: C.attn, checked: C.label2 }

function EnterSwallowInput(props: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'rows'>) {
  return (
    <AutoGrowInput
      {...props}
      maxLength={MAX_TEXT}
      // Enter는 아무것도 보내지 않는다. 한글 조합 중 Enter는 조합을 확정하는 키라 건드리지 않는다.
      onKeyDown={(e) => {
        if (swallowEnter({ key: e.key, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) e.preventDefault()
      }}
    />
  )
}

function Options({
  q,
  draft,
  narrow,
  groupRef,
  disabled,
  onChange,
}: {
  q: QuestionnaireQuestion
  draft: Draft
  narrow: boolean
  groupRef: Ref<HTMLDivElement>
  disabled: boolean
  onChange: (d: Draft) => void
}) {
  const t = useT()
  const multi = q.kind === 'multi'
  const rowStyle = { alignItems: 'flex-start', gap: 12, padding: '12px 16px', minHeight: narrow ? 48 : 44 } as const
  const inputStyle = { flex: 1, minWidth: 0, border: 'none', outline: 'none', background: 'transparent', fontSize: 15, color: C.label } as const
  return (
    <div
      ref={groupRef}
      tabIndex={-1}
      role={q.kind === 'single' ? 'radiogroup' : 'group'}
      aria-label={q.text}
      className="choice-group"
      style={{ outline: 'none' }}
    >
      {q.kind === 'text' ? (
        <div className="choice-row" style={{ padding: '12px 16px' }}>
          <textarea
            value={draft.custom}
            disabled={disabled}
            onChange={(e) => onChange(setCustom(q, draft, e.target.value))}
            maxLength={MAX_TEXT}
            rows={3}
            aria-label={q.text}
            placeholder={t('session.questionnaire.textPlaceholder')}
            className="choice-other"
            style={{ ...inputStyle, width: '100%', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5 }}
          />
        </div>
      ) : (
        <>
          {(q.options ?? []).map((o) => {
            const on = draft.chosen.includes(o.label)
            return (
              <button
                key={o.label}
                type="button"
                role={multi ? 'checkbox' : 'radio'}
                aria-checked={on}
                disabled={disabled}
                onClick={() => onChange(pickOption(q, draft, o.label))}
                className="choice-row press flex w-full text-left"
                style={rowStyle}
              >
                <Mark multi={multi} on={on} live />
                <span className="min-w-0">
                  <span style={{ display: 'block', fontSize: 15, fontWeight: 500, color: C.label, overflowWrap: 'anywhere' }}>{o.label}</span>
                  {o.description && <span style={{ display: 'block', fontSize: 13, color: C.label2, marginTop: 2 }}>{o.description}</span>}
                </span>
              </button>
            )
          })}
          {/* 직접 입력 — 묶음의 마지막 선택 줄. */}
          <label className="choice-row flex" style={{ ...rowStyle, alignItems: 'center', cursor: 'text' }}>
            <Mark multi={multi} on={!!draft.custom.trim()} live />
            <EnterSwallowInput
              value={draft.custom}
              disabled={disabled}
              onChange={(e) => onChange(setCustom(q, draft, e.target.value))}
              placeholder={t('session.questionnaire.customPlaceholder')}
              aria-label={`${q.text} — ${t('session.questionnaire.customPlaceholder')}`}
              className="choice-other"
              style={inputStyle}
            />
          </label>
        </>
      )}
      <label className="choice-row flex" style={{ ...rowStyle, alignItems: 'center', cursor: 'text' }}>
        <span style={{ fontSize: 13, color: C.label2, flexShrink: 0 }}>{t('session.questionnaire.note')}</span>
        <EnterSwallowInput
          value={draft.note}
          disabled={disabled}
          onChange={(e) => onChange({ ...draft, note: e.target.value })}
          aria-label={`${q.text} — ${t('session.questionnaire.note')}`}
          className="choice-other"
          style={inputStyle}
        />
      </label>
    </div>
  )
}

/** 확인 항목 — 접지 않고 「정상 / 이상」 두 단추를 늘 보인다. 「이상」일 때만 메모 칸이 열린다. */
function CheckAnswer({ q, draft, narrow, disabled, onChange }: { q: QuestionnaireQuestion; draft: Draft; narrow: boolean; disabled: boolean; onChange: (d: Draft) => void }) {
  const t = useT()
  return (
    <div className="flex flex-col" style={{ gap: 8, paddingBottom: 12 }}>
      <div role="group" aria-label={q.text} className="flex" style={{ gap: 8 }}>
        {(q.options ?? []).map((o, i) => {
          const on = draft.chosen[0] === o.label
          const Icon = i === 0 ? Check : TriangleAlert
          const color = i === 0 ? C.ok : C.attn
          return (
            <Button
              key={o.label}
              tone="gray"
              grow
              height={narrow ? 48 : 44}
              fontSize={15}
              aria-pressed={on}
              disabled={disabled}
              onClick={() => onChange(pickOption(q, draft, o.label))}
              style={{
                flexBasis: 0,
                border: `2px solid ${on ? color : 'transparent'}`,
                ...(on && { background: i === 0 ? C.okSoft : C.attnSoft, color, fontWeight: 700 }),
              }}
            >
              <Icon size={16} aria-hidden />
              {o.label}
            </Button>
          )
        })}
      </div>
      {isProblem(q, draft) && (
        <label className="flex flex-col" style={{ gap: 4 }}>
          <span style={{ fontSize: 13, color: C.label2 }}>{t('session.questionnaire.memo')}</span>
          <EnterSwallowInput
            value={draft.note}
            disabled={disabled}
            onChange={(e) => onChange({ ...draft, note: e.target.value })}
            style={{
              width: '100%',
              minHeight: narrow ? 48 : 44,
              padding: '10px 12px',
              border: `1px solid ${C.sep}`,
              borderRadius: R.field,
              background: 'transparent',
              fontSize: 15,
              color: C.label,
            }}
          />
        </label>
      )}
    </div>
  )
}

export function QuestionnaireCard({
  sessionId,
  id,
  questions,
  state,
  canRecord = true,
}: {
  sessionId: string
  id: string
  questions: QuestionnaireQuestion[]
  state: QuestionnaireState
  /** 되돌린 대화에서는 메모에 남기는 버튼을 그리지 않는다. */
  canRecord?: boolean
}) {
  const t = useT()
  const narrow = useStore().isNarrow
  const [drafts, setDrafts] = useState<Drafts>(() => memory.get(id)?.drafts ?? initialDrafts(questions))
  const [expanded, setExpanded] = useState<string | null>(null)
  const [busy, setBusy] = useState<'send' | 'skip' | null>(null)
  const [failed, setFailed] = useState<'send' | 'skip' | null>(null)
  // 서버 사건이 오기 전에 보내기가 성공했으면 읽기 전용으로 먼저 바꾼다. 되돌리기로 다시 열리면 푼다.
  const [sentOk, setSentOk] = useState(false)
  const [skipOk, setSkipOk] = useState(false)
  const [prevStatus, setPrevStatus] = useState(state.status)
  if (prevStatus !== state.status) {
    setPrevStatus(state.status)
    if (state.status === 'open') {
      setSentOk(false)
      setSkipOk(false)
    }
  }
  const groupRef = useRef<HTMLDivElement>(null)
  const focusOnOpen = useRef(false)
  // 줄을 펼치면 초점이 선택지 묶음으로 간다(키보드만으로 답할 수 있게).
  useEffect(() => {
    if (!expanded || !focusOnOpen.current) return
    focusOnOpen.current = false
    groupRef.current?.focus()
  }, [expanded])

  const readOnly = state.status !== 'open' || sentOk || skipOk
  const shown: Drafts =
    state.status === 'answered'
      ? Object.fromEntries(questions.map((q) => [q.id, draftFromAnswer(state.answers[q.id])]))
      : drafts
  const view = cardView(questions, shown)
  const continued = state.status === 'continued'
  const skippedAll = state.status === 'skipped' || skipOk
  const hideAnswers = continued || skippedAll

  function change(qid: string, next: Draft) {
    const all = { ...drafts, [qid]: next }
    setDrafts(all)
    setFailed(null)
    memory.set(id, { drafts: all, sent: memory.get(id)?.sent ?? null })
  }
  function toggle(qid: string) {
    focusOnOpen.current = expanded !== qid
    setExpanded(expanded === qid ? null : qid)
  }
  async function submit() {
    if (busy || readOnly) return
    const answers = buildAnswers(questions, drafts)
    const sent = answerMessageId(memory.get(id)?.sent, answers, () => crypto.randomUUID())
    memory.set(id, { drafts, sent })
    setBusy('send')
    setFailed(null)
    const ok = await actions.sendQuestionnaireAnswer(sessionId, id, answers, sent.id)
    setBusy(null)
    if (ok) setSentOk(true)
    else setFailed('send')
  }

  async function skip() {
    if (busy || readOnly) return
    setBusy('skip')
    setFailed(null)
    const ok = await actions.skipQuestionnaire(sessionId, id)
    setBusy(null)
    if (ok) setSkipOk(true)
    else setFailed('skip')
  }

  // 확인 항목의 결과는 모두 답한 뒤에만 말한다. 확인 항목이 있으면 「추천대로」 글은 쓰지 않는다.
  const statusText =
    [
      view.changed > 0 ? t('session.questionnaire.changedCount', { n: view.changed }) : '',
      view.unanswered > 0 ? t('session.questionnaire.unansweredCount', { n: view.unanswered }) : '',
      view.checks > 0 && view.unanswered === 0
        ? view.problems > 0
          ? t('session.questionnaire.problemCount', { n: view.problems })
          : t('session.questionnaire.allOk')
        : '',
    ]
      .filter(Boolean)
      .join(' · ') || t('session.questionnaire.allRecommended')

  // 퀵바가 누르는 보내기는 늘 최신 답을 보내야 하므로 렌더마다 최신 submit을 ref에 담고 안정된 함수로 넘긴다.
  const submitRef = useRef(submit)
  const footerRef = useRef<HTMLDivElement>(null)
  const [stableSubmit] = useState(() => () => void submitRef.current())
  const [scrollToCard] = useState(() => () => scrollToCardEl(footerRef.current?.closest<HTMLElement>('.action-card') ?? null))
  useEffect(() => {
    submitRef.current = submit
  })
  useEffect(() => {
    if (readOnly) {
      clearQnSnapshot(id)
      return
    }
    setQnSnapshot(id, { done: view.answered, total: view.total, statusText, asIs: view.asIs, busy: busy === 'send', failed: failed === 'send', submit: stableSubmit, scrollToCard })
  }, [readOnly, id, view.answered, view.total, statusText, view.asIs, busy, failed, stableSubmit, scrollToCard])
  useEffect(() => () => clearQnSnapshot(id), [id])
  useReportQnFooter(id, footerRef, !readOnly)

  return (
    <ActionCard pending={!readOnly} result="answer">
      <ActionCardHeader pending={!readOnly} icon={<ClipboardList size={16} />}>
        <ActionCardTitle title={t(view.checks === view.total ? 'session.questionnaire.checkTitle' : 'session.questionnaire.title', { n: view.total })} />
        {!hideAnswers && (
          <span style={{ fontSize: 13, color: C.label2, flexShrink: 0 }}>
            {t('session.questionnaire.progress', { done: view.answered, total: view.total })}
          </span>
        )}
      </ActionCardHeader>

      <div className="flex flex-col">
        {view.rows.map((row, i) => {
          const open = !readOnly && expanded === row.q.id
          const panelId = `qn-${id}-${row.q.id}`
          const check = row.q.kind === 'check'
          // 읽기 전용 확인 줄은 「이상」의 메모까지 보인다.
          const memo = isProblem(row.q, row.draft) ? row.draft.note.trim() : ''
          const shownText = memo ? `${row.shown} · ${t('session.questionnaire.memo')}: ${memo}` : row.shown
          const answerText = hideAnswers ? '' : shownText || t('session.questionnaire.skipped')
          const showTag = !hideAnswers && row.status !== 'checked' && !(readOnly && row.status === 'needed')
          const head = (
            <>
              <span aria-hidden style={{ width: 22, flexShrink: 0, fontSize: 13.5, fontWeight: 600, color: C.label3, marginTop: 1 }}>
                {i + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span style={{ display: 'block', fontSize: 15, fontWeight: 500, lineHeight: 1.45, color: C.label, overflowWrap: 'anywhere' }}>
                  {row.q.text}
                </span>
                {!hideAnswers && (
                  <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 8, marginTop: 2 }}>
                    {/* 펼친 동안은 아래 입력란이 답을 보여 주므로 같은 글을 위에 또 그리지 않는다(길어지면 입력란이 밀려 내려간다). */}
                    {!open && (readOnly || (!check && row.status !== 'needed')) && (
                      <span style={{ fontSize: 14, color: row.status === 'needed' ? C.label3 : C.label2, overflowWrap: 'anywhere' }}>{answerText}</span>
                    )}
                    {showTag && (
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: TAG_COLOR[row.status] }}>{t(TAG_KEY[row.status])}</span>
                    )}
                  </span>
                )}
              </span>
            </>
          )
          const headStyle = { gap: 12, alignItems: 'flex-start', minHeight: narrow ? 48 : 44, padding: '10px 0' } as const
          return (
            <div key={row.q.id} style={i > 0 ? { borderTop: `0.5px solid ${C.sepSoft}` } : undefined}>
              {readOnly || check ? (
                <div className="flex w-full" style={headStyle}>
                  {head}
                </div>
              ) : (
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={panelId}
                  onClick={() => toggle(row.q.id)}
                  className="press-dim flex w-full text-left"
                  style={{ ...headStyle, background: 'none', border: 'none', cursor: 'pointer' }}
                >
                  {head}
                  <ChevronDown
                    size={18}
                    aria-hidden
                    className="chev-flip"
                    data-open={open ? '1' : undefined}
                    style={{ flexShrink: 0, marginTop: 2, color: C.label3 }}
                  />
                </button>
              )}
              {check && !readOnly && (
                <CheckAnswer q={row.q} draft={drafts[row.q.id] ?? NO_DRAFT} narrow={narrow} disabled={!!busy} onChange={(next) => change(row.q.id, next)} />
              )}
              {open && (
                <div id={panelId} className="flex flex-col" style={{ gap: 8, paddingBottom: 12 }}>
                  <Options
                    q={row.q}
                    draft={drafts[row.q.id] ?? NO_DRAFT}
                    narrow={narrow}
                    groupRef={groupRef}
                    disabled={!!busy}
                    onChange={(next) => change(row.q.id, next)}
                  />
                  {row.status !== 'needed' && (
                    <button className="press"
                      type="button"
                      disabled={!!busy}
                      onClick={() => change(row.q.id, clearAnswer(drafts[row.q.id] ?? NO_DRAFT))}
                      style={{
                        alignSelf: 'flex-end',
                        minHeight: narrow ? 44 : 36,
                        padding: '0 12px',
                        fontSize: 13,
                        color: C.label2,
                        background: 'none',
                        border: 'none',
                        cursor: 'pointer',
                      }}
                    >
                      {t('session.questionnaire.skip')}
                    </button>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>

      {canRecord && state.status === 'answered' && (
        <DecisionNoteButton sessionId={sessionId} items={view.rows.flatMap((r) => {
          if (!r.shown) return []
          const memo = isProblem(r.q, r.draft) ? r.draft.note.trim() : ''
          return [{ question: r.q.text, answer: memo ? `${r.shown} (${t('session.questionnaire.memo')}: ${memo})` : r.shown }]
        })} />
      )}
      {readOnly ? (
        <ActionCardFooter color={hideAnswers ? C.label3 : C.tint}>
          {skippedAll ? t('session.questionnaire.skipped') : continued ? t('session.questionnaire.continued') : t('session.questionnaire.sent')}
        </ActionCardFooter>
      ) : (
        // 아래 줄 — 카드 좌우·하단 끝까지 채우는 구분 푸터. 화면 밖으로 밀리면 입력창 위 퀵바가 대신 보낸다.
        <div ref={footerRef} className="questionnaire-footer">
          {failed && (
            <div role="alert" style={{ width: '100%', fontSize: 13, color: C.del }}>
              {t(failed === 'skip' ? 'session.questionnaire.skipFailed' : 'session.questionnaire.sendFailed')}
            </div>
          )}
          <span style={{ fontSize: 13, fontWeight: 500, color: C.label2, minWidth: 0 }}>{statusText}</span>
          <div className="flex" style={{ gap: 10 }}>
            <Button
              tone="gray"
              height={narrow ? 48 : 44}
              paddingX={20}
              fontSize={15}
              busy={busy === 'skip'}
              disabled={!!busy}
              onClick={skip}
            >
              {t('session.questionnaire.skip')}
            </Button>
            <Button
              tone="primary"
              height={narrow ? 48 : 44}
              paddingX={20}
              fontSize={15}
              busy={busy === 'send'}
              disabled={!!busy}
              onClick={submit}
            >
              {view.asIs ? t('session.questionnaire.sendAsIs') : t('session.questionnaire.sendRecommended')}
            </Button>
          </div>
        </div>
      )}
    </ActionCard>
  )
}

/** 모델이 질문지 상자를 쓰는 동안 그 자리에 놓는 빈 카드. 움직임이 없다. */
export function QuestionnairePendingCard() {
  const t = useT()
  const bar = (width: string) => <div style={{ height: 12, width, borderRadius: 6, background: C.fill }} />
  return (
    <ActionCard pending result="answer">
      <div role="status" aria-busy="true" className="flex flex-col" style={{ gap: 14 }}>
        <ActionCardHeader pending icon={<ClipboardList size={16} />}>
          <ActionCardTitle title={t('session.questionnaire.pending')} />
        </ActionCardHeader>
        <div className="flex flex-col" style={{ gap: 10 }} aria-hidden>
          {bar('78%')}
          {bar('52%')}
        </div>
      </div>
    </ActionCard>
  )
}
