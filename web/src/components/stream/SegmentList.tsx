// 보이는 구간의 세그먼트를 실제 컴포넌트로 바꾸는 곳 — 조각을 만드는 일은 `lib/streamSegments.ts`의
//   순수 함수가, 스크롤 위치 계산은 `useStreamScroll.ts`가 맡는다. 여기는 그리기만 한다.
//   모르는 종류는 조용히 무시한다(크래시 금지).
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { actions, getState, providerName, useStore } from '../../lib/store'
import { api } from '../../lib/api'
import { useT } from '../../lib/i18n'
import { buildStreamSegments, type StreamSeg } from '../../lib/streamSegments'
import { advanceEntranceState, createEntranceState, entranceKindOf } from '../../lib/messageEntrance'
import { flightHides, getFlights, landFlightsOf, subscribeFlights } from '../../lib/chatFlight'
import type { AetherEvent } from '../../lib/types'
import { C, FONT, R } from '../../design/tokens'
import { Spinner } from '../ui'
import { Markdown } from '../Markdown'
import { PermissionCard } from '../PermissionCard'
import { PlanCard } from '../PlanCard'
import { QuestionCard } from '../QuestionCard'
import { QuestionnaireCard, QuestionnairePendingCard } from '../QuestionnaireCard'
import { AuthExpiredBanner, CommandOperationBanner, NoticeBanner } from './Banners'
import { AssistantBubble, ChoiceBubble, UserBubble } from './Bubbles'
import { ResponseCopy, answerContextMenu } from './ResponseCopy'
import { PlanNote } from './PlanNote'
import { ReasoningNote } from './ReasoningNote'
import { ResultFooter } from './ResultFooter'
import { TurnReceiptCard } from './TurnReceiptCard'
import { WorkNote } from './WorkNote'
import { ToolRun } from './ToolRun'
import { TeamRun } from './TeamRun'

/** 슬래시 명령(/context·/usage 등)의 텍스트 출력 — 표 형식 보존 위해 고정폭 pre-wrap 블록으로. */
function CommandOutput({ text }: { text: string }) {
  return (
    <div
      className="self-stretch scroll-area"
      style={{
        background: C.bg2,
        borderRadius: R.field,
        padding: '10px 14px',
        fontFamily: FONT.mono,
        fontSize: 12.5,
        lineHeight: 1.5,
        color: C.label2,
        whiteSpace: 'pre-wrap',
        overflowX: 'auto',
      }}
    >
      {text}
    </div>
  )
}

/**
 * 세그먼트 서술 → 실제 컴포넌트. 텍스트·도구런은 아래 SegmentList가 직접 그리므로 여기 없다.
 * 빌더는 순수 함수라 콜백을 모른다 — 사용자가 누르는 버튼(학습 결과 보기)은 여기서 붙인다.
 */
function renderSeg(seg: StreamSeg, sessionId: string, readOnly = false): ReactNode {
  switch (seg.kind) {
    case 'user':
      // 읽기 전용이면 seq를 안 넘겨 되돌리기 버튼·메뉴가 빠지고 복사만 남는다.
      return <UserBubble sessionId={sessionId} seq={readOnly ? undefined : seg.seq} text={seg.text} images={seg.images} documents={seg.documents} texts={seg.texts} autoSent={readOnly ? undefined : seg.autoSent} handoffFrom={seg.handoffFrom} />
    case 'banner':
      return <NoticeBanner variant={seg.variant} text={seg.text} />
    case 'reasoning':
      return <ReasoningNote text={seg.text} />
    case 'plan':
      return <PlanNote text={seg.text} />
    case 'planCard':
      return <PlanCard req={seg.req} resolved={seg.resolved} />
    case 'authExpired': {
      const openTerminal = readOnly ? undefined : () => {
        const st = getState()
        const session = st.sessions.find((x) => x.id === sessionId)
        const pid = session?.provider
        const p = pid ? st.providers?.find((x) => x.id === pid) : undefined
        actions.openServerTerminal({ providerId: p?.id, providerName: p?.displayName, loginCommand: p?.loginCommand })
      }
      return <AuthExpiredBanner text={seg.text} onOpenTerminal={openTerminal} />
    }
    case 'permission':
      return <PermissionCard req={seg.req} resolved={seg.resolved} />
    case 'question':
      return <QuestionCard sessionId={readOnly ? undefined : sessionId} req={seg.req} resolved={seg.resolved} skipped={seg.skipped} savedAnswers={seg.savedAnswers} />
    case 'questionnaire':
      return <QuestionnaireCard sessionId={sessionId} id={seg.id} questions={seg.questions} state={seg.state} canRecord={!readOnly} />
    case 'questionnairePending':
      return <QuestionnairePendingCard />
    case 'choice':
      return <ChoiceBubble labels={seg.labels} />
    case 'result':
      return <ResultFooter turn={seg.turn} ts={seg.ts} />
    case 'receipt':
      return <TurnReceiptCard sessionId={sessionId} turnSeq={seg.turnSeq} endSeq={seg.endSeq} hint={seg.hint} />
    case 'commandOutput':
      return <CommandOutput text={seg.text} />
    case 'operation':
      return <CommandOperationBanner state={seg.state} text={seg.text} />
    case 'live':
      // 작업 중 알림은 자기 상태(방금까지 보이던 말)를 들고 교체 애니메이션을 돌린다 — 빌더는 지금 말만 준다.
      return <WorkNote text={seg.text} />
    default:
      return null
  }
}

/**
 * 창 안의 세그먼트를 순서대로 그린다.
 *   `data-seq`는 두 곳이 읽는 좌표다 — 이전 묶음을 붙인 뒤 위치를 되돌릴 때(scrollAnchor)와
 *   검색 결과로 이동할 때(useJumpToSeq). 지우지 마라.
 *   `data-seg`는 조각 종류를 화면에 남기는 표식이다 — 시각 확인 하네스(server/test/visual)가 이걸로
 *   "끝난 턴은 명령 요약 줄 → 최종 답변 순서인가" 같은 배치를 기계로 대조한다.
 *   텍스트 세그먼트 래퍼가 `display:contents`인 것도 의도다(버블이 부모 flex의 직접 자식으로 남아야 정렬이 맞다).
 *   떠오르는 등장(msg-in)은 이 목록이 뜬 뒤 끝에 새로 붙은 조각에만 건다. 세션을 열 때 이미 있던 지난 대화와
 *   위로 덧붙는 더 오래된 묶음까지 떠오르면, 화면 전체가 한꺼번에 움직여 "새로 온 말"이 무엇인지 안 보인다.
 */
export function SegmentList({
  sessionId,
  segs,
  flashSeq,
  running,
  waiting,
  readOnly = false,
}: {
  sessionId: string
  segs: StreamSeg[]
  flashSeq: number | null
  running: boolean
  waiting?: boolean
  /** 되돌린 대화를 펼쳐 보일 때. 좌표·강조·등장 효과 없이 그리고, 복사 말고는 누를 곳이 없다. */
  readOnly?: boolean
}) {
  // 지금 열린 세션에서 새로 추가된 조각만 방향에 맞춰(내 말=msg-in-user, 응답=msg-in-bot) 떠오른다.
  //   effect가 아니라 렌더 중에 전진시킨다 — 한 번 그려진 뒤에 막으면 이미 늦다.
  const [entrance, setEntrance] = useState(() => createEntranceState(sessionId, segs))
  const nextEntrance = readOnly ? entrance : advanceEntranceState(entrance, sessionId, segs)
  if (nextEntrance !== entrance) setEntrance(nextEntrance)
  // 방금 보낸 내 말풍선은 입력창 알약에서 날아오는 동안 자리만 차지하고 숨는다(chatFlight.ts). 다른 세션으로 바뀌면 비행을 끝낸다.
  const flights = useSyncExternalStore(subscribeFlights, getFlights)
  useEffect(() => () => landFlightsOf(sessionId), [sessionId])
  return (
    <>
      {segs.map((seg, i) => {
        const sq = seg.seq
        const flash = !readOnly && flashSeq === sq ? ' seg-flash' : ''
        const kind = readOnly ? 'none' : entranceKindOf(nextEntrance, seg)
        const enter = kind === 'user' ? 'msg-in-user ' : kind === 'bot' ? 'msg-in-bot ' : ''
        const at = readOnly ? {} : { 'data-seq': sq }
        if (seg.kind === 'rewound') {
          if (readOnly) return null
          return (
            <div key={seg.key} data-seq={sq} data-seg="rewound" className={enter + 'flex flex-col self-stretch' + flash}>
              <RewoundNote sessionId={sessionId} after={seg.after} until={seg.until} messages={seg.messages} />
            </div>
          )
        }
        if (seg.kind === 'user')
          return (
            <div key={seg.key} {...at} data-seg="user" className={'flex flex-col' + flash} style={{ gap: 14 }}>
              <UserBubble
                sessionId={sessionId}
                seq={readOnly ? undefined : seg.seq}
                text={seg.text}
                images={seg.images}
                documents={seg.documents}
                texts={seg.texts}
                autoSent={readOnly ? undefined : seg.autoSent}
                handoffFrom={seg.handoffFrom}
                enterClass={enter.trim() || undefined}
                flightKey={kind === 'user' && seg.optimistic ? seg.key : undefined}
                flying={!readOnly && flightHides(flights, sessionId, seg.key, seg.text, !!seg.optimistic)}
              />
            </div>
          )
        if (seg.kind === 'choice')
          return (
            <div key={seg.key} {...at} data-seg="choice" className={'flex flex-col' + flash} style={{ gap: 14 }} inert={readOnly || undefined}>
              <ChoiceBubble labels={seg.labels} enterClass={enter.trim() || undefined} />
            </div>
          )
        if (seg.kind === 'text') {
          // 답이 흘러나오는 중(마지막 조각이 쓰이는 동안)에는 우클릭 메뉴를 만들지 않는다.
          // display: contents 래퍼에는 transform/opacity 애니메이션이 적용되지 않으므로 실제 박스인 AssistantBubble에 붙인다.
          const menu = running && i === segs.length - 1 ? undefined : answerContextMenu(seg.text)
          return (
            <div key={seg.key} {...at} data-seg="text" className={'self-start' + flash} style={{ display: 'contents' }}>
              <AssistantBubble className={enter.trim() || undefined} onContextMenu={menu}>
                <Markdown size={15.5}>{seg.text}</Markdown>
                <ResponseCopy text={seg.text} menu={menu} />
              </AssistantBubble>
            </div>
          )
        }
        if (seg.kind === 'tools')
          return (
            <div key={seg.key} {...at} data-seg="tools" className={enter + 'flex flex-col self-stretch' + flash} style={{ gap: 14 }} inert={readOnly || undefined}>
              <ToolRun tools={seg.tools} live={!readOnly && running && i === segs.length - 1} />
            </div>
          )
        if (seg.kind === 'team')
          return (
            <div key={seg.key} {...at} data-seg="team" className={enter + 'flex flex-col self-stretch' + flash} style={{ gap: 14 }} inert={readOnly || undefined}>
              <TeamRun tasks={seg.tasks} waiting={!readOnly && !!waiting && i === segs.length - 1} />
            </div>
          )
        return (
          <div key={seg.key} {...at} data-seg={seg.kind} className={enter + 'flex flex-col' + flash} style={{ gap: 14 }} inert={readOnly || undefined}>
            {renderSeg(seg, sessionId, readOnly)}
          </div>
        )
      })}
    </>
  )
}

/**
 * 되돌려서 숨긴 구간의 접힌 표시줄. 누르면 숨긴 대화를 서버에서 읽어 읽기 전용으로 펼친다.
 * 흐리게(opacity) 처리하지 않는다 — 글자 대비가 깨진다. 왼쪽 세로줄과 머리글로 "지나간 대화"임을 보인다.
 */
function RewoundNote({ sessionId, after, until, messages }: { sessionId: string; after: number; until: number; messages: number }) {
  const t = useT()
  const s = useStore()
  const [open, setOpen] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'loading' | 'failed' | 'done'>('idle')
  const [events, setEvents] = useState<AetherEvent[]>([])
  const [truncated, setTruncated] = useState(false)
  const load = async () => {
    setPhase('loading')
    try {
      const res = await api.getHiddenEvents(sessionId, after, until)
      setEvents(res.events)
      setTruncated(res.truncated)
      setPhase('done')
    } catch {
      setPhase('failed')
    }
  }
  const toggle = () => {
    if (open) return setOpen(false)
    setOpen(true)
    if (phase !== 'done' && phase !== 'loading') void load()
  }
  const inner =
    phase === 'done'
      ? buildStreamSegments({ items: events, turn: 'idle', providerName: providerName(s, s.sessions.find((x) => x.id === sessionId)?.provider), answers: {}, view: s.transcriptView, t }).segs
      : []
  const line = { flex: 1, height: 1, background: C.sep }
  return (
    <>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="press-dim hit-44 flex items-center self-stretch cursor-pointer"
        style={{ gap: 10, minHeight: 32, color: C.label3, fontSize: 13 }}
      >
        <span style={line} />
        <span className="inline-flex items-center" style={{ gap: 4 }}>
          <ChevronRight size={14} className="chev-rot" data-open={open ? '1' : undefined} />
          {messages > 0 ? t('stream.rewound.label', { n: messages }) : t('stream.rewound.labelPlain')} · {t(open ? 'stream.rewound.hide' : 'stream.rewound.show')}
        </span>
        <span style={line} />
      </button>
      {open && (
        <div className="flex flex-col" style={{ gap: 14, marginTop: 8, paddingLeft: 12, borderLeft: `2px solid ${C.sep}` }}>
          <div style={{ fontSize: 12, color: C.label3 }}>{t('stream.rewound.heading')}</div>
          {phase === 'loading' && (
            <div role="status" className="flex items-center" style={{ gap: 8, fontSize: 13, color: C.label3 }}>
              <Spinner size={12} thickness={2} />
              {t('stream.rewound.loading')}
            </div>
          )}
          {phase === 'failed' && (
            <button type="button" onClick={() => void load()} className="press self-start cursor-pointer" style={{ fontSize: 13, color: C.label3 }}>
              {t('stream.rewound.failed')}
            </button>
          )}
          {phase === 'done' && <SegmentList readOnly sessionId={sessionId} segs={inner} flashSeq={null} running={false} />}
          {phase === 'done' && truncated && <div style={{ fontSize: 12, color: C.label3 }}>{t('stream.rewound.truncated', { n: events.length })}</div>}
        </div>
      )}
    </>
  )
}
