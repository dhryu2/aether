// 보이는 구간의 세그먼트를 실제 컴포넌트로 바꾸는 곳 — 조각을 만드는 일은 `lib/streamSegments.ts`의
//   순수 함수가, 스크롤 위치 계산은 `useStreamScroll.ts`가 맡는다. 여기는 그리기만 한다.
//   모르는 종류는 조용히 무시한다(크래시 금지).
import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { actions, activeProviderId, canReauthProvider, getState, providerName, useStore } from '../../lib/store'
import { api } from '../../lib/api'
import { useT } from '../../lib/i18n'
import { buildStreamSegments, type StreamSeg } from '../../lib/streamSegments'
import type { AetherEvent } from '../../lib/types'
import { C, FONT, R } from '../../design/tokens'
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
 * 빌더는 순수 함수라 콜백을 모른다 — 사용자가 누르는 버튼(재인증·학습 결과 보기)은 여기서 붙인다.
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
      // 다시 로그인할 통로가 없는 서비스면 버튼을 안 그린다 — 눌러도 안 되는 버튼은 안내가 아니라 함정이다(8h).
      const st = getState()
      const provider = st.sessions.find((x) => x.id === sessionId)?.provider ?? activeProviderId(st)
      const reauth = provider && canReauthProvider(st, provider) ? () => actions.openProviderAuth(provider) : undefined
      return <AuthExpiredBanner text={seg.text} onReauth={reauth} />
    }
    case 'permission':
      return <PermissionCard req={seg.req} resolved={seg.resolved} />
    case 'question':
      return <QuestionCard req={seg.req} resolved={seg.resolved} skipped={seg.skipped} savedAnswers={seg.savedAnswers} />
    case 'questionnaire':
      return <QuestionnaireCard sessionId={sessionId} id={seg.id} questions={seg.questions} state={seg.state} />
    case 'questionnairePending':
      return <QuestionnairePendingCard />
    case 'choice':
      return <ChoiceBubble labels={seg.labels} />
    case 'result':
      return <ResultFooter turn={seg.turn} ts={seg.ts} />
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
  // 처음 그릴 때(세션이 바뀔 때 포함) 있던 조각의 이름과 가장 큰 seq. 이보다 뒤에 온 새 조각만 떠오른다.
  //   이름도 함께 보는 이유: 쓰는 중인 답은 이름이 그대로인 채 seq만 커진다. seq만 보면 처음부터 있던 그 조각에
  //   도중에 클래스가 붙어 애니메이션이 갑자기 돈다.
  //   effect가 아니라 렌더 중에 고친다 — 한 번 움직인 뒤에 막으면 이미 늦다.
  const [base, setBase] = useState(() => quietBase(sessionId, segs))
  if (base.sessionId !== sessionId) setBase(quietBase(sessionId, segs))
  return (
    <>
      {segs.map((seg, i) => {
        const sq = seg.seq
        const flash = !readOnly && flashSeq === sq ? ' seg-flash' : ''
        const enter = !readOnly && sq > base.seq && !base.keys.has(seg.key) ? 'msg-in ' : ''
        const at = readOnly ? {} : { 'data-seq': sq }
        if (seg.kind === 'rewound') {
          if (readOnly) return null
          return (
            <div key={seg.key} data-seq={sq} data-seg="rewound" className={enter + 'flex flex-col self-stretch' + flash}>
              <RewoundNote sessionId={sessionId} after={seg.after} until={seg.until} messages={seg.messages} />
            </div>
          )
        }
        if (readOnly && seg.kind === 'user')
          return (
            <div key={seg.key} data-seg="user" className="flex flex-col" style={{ gap: 14 }}>
              {renderSeg(seg, sessionId, true)}
            </div>
          )
        if (seg.kind === 'text') {
          // 답이 흘러나오는 중(마지막 조각이 쓰이는 동안)에는 우클릭 메뉴를 만들지 않는다.
          const menu = running && i === segs.length - 1 ? undefined : answerContextMenu(seg.text)
          return (
            <div key={seg.key} {...at} data-seg="text" className={enter + 'self-start' + flash} style={{ display: 'contents' }}>
              <AssistantBubble onContextMenu={menu}>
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

function quietBase(sessionId: string, segs: StreamSeg[]) {
  return { sessionId, seq: segs.reduce((m, x) => Math.max(m, x.seq), -1), keys: new Set(segs.map((x) => x.key)) }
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
        className="press hit-44 flex items-center self-stretch cursor-pointer"
        style={{ gap: 10, minHeight: 32, color: C.label3, fontSize: 13 }}
      >
        <span style={line} />
        <span className="inline-flex items-center" style={{ gap: 4 }}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          {messages > 0 ? t('stream.rewound.label', { n: messages }) : t('stream.rewound.labelPlain')} · {t(open ? 'stream.rewound.hide' : 'stream.rewound.show')}
        </span>
        <span style={line} />
      </button>
      {open && (
        <div className="flex flex-col" style={{ gap: 14, marginTop: 8, paddingLeft: 12, borderLeft: `2px solid ${C.sep}` }}>
          <div style={{ fontSize: 12, color: C.label3 }}>{t('stream.rewound.heading')}</div>
          {phase === 'loading' && <div style={{ fontSize: 13, color: C.label3 }}>{t('stream.rewound.loading')}</div>}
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
