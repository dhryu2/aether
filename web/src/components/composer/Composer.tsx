// W16. Composer — 자동확장 멀티라인 입력 + 전송↑ + Stop. running/requires 시 Stop 노출, idle+텍스트일 때만 전송 활성.
//  · 모바일: textarea(1→N줄 자동확장, 상한 후 내부 스크롤), 안전영역 하단 패딩, 터치 타깃 확대.
//  · Enter=전송 / Shift+Enter=줄바꿈. IME(한글) 조합 중 Enter는 전송 안 함(조합 확정용).
//  · ``` 또는 ~~~ 만 있는 줄에서 Shift+Enter 는 코드 상자를 연다. 상자 안에서는 Enter 도 줄바꿈이다.
//  · 세션별 드래프트(⑤): 입력을 활성세션 키로 sessionStorage 보관 → 전환 시 분리·새로고침 생존.
//  · 슬래시 메뉴(⑥): "/" 입력 시 명령 목록(필터·↑↓·Enter/Tab 채우기·Esc 닫기)으로 발견성 제공.
//  화면 조각은 composer/ 아래로, 순수 로직은 lib/attachments.ts·lib/slashCommands.ts·lib/composerBlocks.ts로 분리했다.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { ListChecks, Upload, X } from 'lucide-react'
import { errMsg } from '../../lib/errors'
import { actions, busyWith, commandKey, composerTurn, getState, modelList, pendingPermission, queuedFor, slashCommandsFor, slashRichFor, supportedEfforts, useStore } from '../../lib/store'
import { drafts } from '../../lib/drafts'
import { useDismiss, useSignal } from '../../lib/hooks'
import {
  blocksFromMessage,
  closeCodeAt,
  decodeDraft,
  encodeDraft,
  mergeRestored,
  neighborBlock,
  openCodeAt,
  removeEmptyCode,
  serializeBlocks,
  setBlockValue,
  soleText,
  textBlock,
  toggleCodeCollapsed,
  type ComposerBlock,
} from '../../lib/composerBlocks'
import { useT } from '../../lib/i18n'
import { appendMention } from '../../lib/projectFiles'
import { reloadGuard } from '../../lib/contractReload'
import { C, R, Z, alpha } from '../../design/tokens'
import { MAX_ATTACH, classify, isHeic, parseFile, pasteDecision, pastedName, splitParsed, type Attachment, type PendingAttach, type Rejected } from '../../lib/attachments'
import { buildSlashCmds, parseSlashCommand, withBriefAlias, type SlashCmd } from '../../lib/slashCommands'
import { ctxOf, ctxStateOf } from '../ctxOf'
import { CTX_WARN_PCT, UsageChip } from '../UsageChip'
import { LimitChip } from './LimitChip'
import { ModelPicker } from '../ModelPicker'
import { EffortPicker } from '../EffortPicker'
import { PermissionPicker } from '../PermissionPicker'
import { ComposerSummaryChip } from './ComposerSummaryChip'
import { ComposerCodeBox } from './ComposerCodeBox'
import { ComposerTextarea, MAX_TA_HEIGHT } from './ComposerTextarea'
import { PermissionQuickBar } from './PermissionQuickBar'
import { QuestionnaireQuickBar } from './QuestionnaireQuickBar'
import { pendingQuestionnaire } from '../../lib/questionnaire'
import { SlashMenu } from './SlashMenu'
import { mentionAt, rankFiles } from '../../lib/fileMention'
import { AttachmentPreview } from './AttachmentPreview'
import { browseDown, browseUp, promptsFor, rememberPrompt, type HistoryBrowse } from '../../lib/promptHistory'
import { ComposerPlusMenu } from './ComposerPlusMenu'
import { MicButton } from './MicButton'
import { InterruptButton } from './InterruptButton'
import { SendButton } from './SendButton'
import { api } from '../../lib/api'
import { BackgroundAnnouncer, BackgroundTasksStrip } from './BackgroundTasksStrip'
import { AutoResumeBar, ScheduleMessageBar } from './AutoResumeBar'
import { HandoffNote } from './HandoffNote'
import type { BackgroundTask, HandoffSource, UserImage, UserDoc, TextAttachment } from '../../lib/types'
import { findRoom, executionId as roomExecutionId } from '../../lib/workspaceRooms'
import { armFlight, prefersReducedMotion } from '../../lib/chatFlight'
import { scrollThenRun } from '../../lib/scrollThenRun'
import { BOTTOM_PX } from '../stream/useStreamScroll'

const NO_TASKS: BackgroundTask[] = [] // 빈 목록을 렌더마다 새로 만들지 않는다(효과 의존성 안정)

/** 칸 폭이 이보다 좁으면 칩 글자를 줄인다. 칸 최소 폭 420에서도 전송 버튼을 밀지 않게 하는 값이다. */
const CHIPS_TIGHT_W = 500
/** 칸 폭이 이보다 좁으면 평소 사용량을 뺀다. 주황으로 바뀌는 경계(CTX_WARN_PCT)부터는 남긴다. */
const USAGE_MIN_W = 600
/** 칸 높이가 이보다 낮으면 글 칸을 일찍 스크롤시킨다. 긴 글을 쓰는 동안에도 대화가 몇 줄은 보이게 하는 값이다. */
const SHORT_PANE_H = 420
const SHORT_PANE_TA = 88

export function Composer({ sessionId }: { sessionId: string }) {
  const s = useStore()
  const t = useT()
  const room = findRoom(s.rooms, sessionId)
  const execId = roomExecutionId(room) ?? sessionId
  // provider interface가 돌려준 실제 지원 명령. /model·/effort의 인자 힌트는 이 세션이 알려준 실제 값으로 채운다
  //   — 둘은 Aether 공통 명령이라 화면이 현재 카탈로그 값을 보강해도 provider 결합이 생기지 않는다.
  // 별칭은 서버 목록 뒤에 붙인다. 앞쪽 순서를 바꾸면 화살표로 고르는 명령이 달라진다.
  const SLASH_CMDS = withBriefAlias(
    buildSlashCmds(slashCommandsFor(s, execId), slashRichFor(s, execId), s.locale, {
      model: modelList(s).map((m) => m.value).join(' · '),
      effort: supportedEfforts(s).join(' · '),
    }),
    t('composer.slash.brief'),
  )
  const active = execId ? s.sessions.find((x) => x.id === execId) : undefined
  const turn = composerTurn(s, execId)
  const bgTasks = active?.backgroundTasks ?? NO_TASKS
  // 중지를 보낸 뒤 목록이 바뀔 때까지 그 작업의 중지 버튼은 비활성이다. 실패하면 알리고 다시 누를 수 있게 푼다.
  const [bgStopping, setBgStopping] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    setBgStopping((cur) => {
      const live = new Set(bgTasks.map((x) => x.id))
      const next = new Set([...cur].filter((id) => live.has(id)))
      return next.size === cur.size ? cur : next
    })
  }, [bgTasks])
  const stopBgTask = (taskId: string) => {
    if (!execId) return
    setBgStopping((cur) => new Set(cur).add(taskId))
    void api.stopBackgroundTask(execId, taskId).catch((e) => {
      actions.showError(errMsg(e))
      setBgStopping((cur) => {
        const next = new Set(cur)
        next.delete(taskId)
        return next
      })
    })
  }
  const [blocks, setBlocks] = useState<ComposerBlock[]>(() => decodeDraft(drafts.get(sessionId))) // 드래프트 키=방 id
  const [attach, setAttach] = useState<Attachment[]>([]) // 첨부 파일(전송 전 대기, 드래프트엔 미포함=휘발)
  // 읽거나 변환하는 중인 파일. 끝나면 attach로 옮긴다. 그동안 보내기를 막는다.
  const [pending, setPending] = useState<PendingAttach[]>([])
  const pendingSeq = useRef(0)
  const cancelledPending = useRef(new Set<number>()) // ×로 지운 자리. 결과가 와도 버린다.
  const attachGen = useRef(0) // 세션을 바꾸면 늘린다. 이전 세션에서 시작한 결과는 버린다.
  const hasAttach = attach.length > 0
  useEffect(() => {
    if (!hasAttach) return
    reloadGuard.attachments++ // 첨부가 남은 칸이 있으면 자동 새로고침을 미룬다(칸이 여럿이라 개수로 센다)
    return () => { reloadGuard.attachments-- }
  }, [hasAttach])
  const [briefMode, setBriefMode] = useState(false) // 다음 한 번만 브리프로 보낸다(드래프트엔 미포함=휘발)
  const [scheduling, setScheduling] = useState(false) // 수동 예약 전송 막대 열림 여부
  const [slashSel, setSlashSel] = useState(0)
  const [sent, setSent] = useState(0) // 보낸 횟수 — 바뀔 때마다 전송 버튼이 한 번 눌린다(SendButton)
  const [slashClosed, setSlashClosed] = useState(false) // Esc로 닫음(다음 입력 시 재오픈)
  const [browse, setBrowse] = useState<HistoryBrowse>({ cursor: null, draft: '' })
  // 입력칸의 @ 파일 고르기. 목록은 메뉴가 열릴 때 한 번 받고 거르기는 여기서 한다. 닫히면 버려 다음 @에서 새 파일도 잡는다.
  const [mention, setMention] = useState<{ blockId: string; start: number; query: string } | null>(null)
  const [fileList, setFileList] = useState<{ id: string; files: string[] } | null>(null)
  const [mentionSel, setMentionSel] = useState(0)
  const fetchedFor = useRef<string | null>(null)
  const closeMention = () => { setMention(null); setFileList(null); fetchedFor.current = null }
  const idRef = useRef(sessionId)
  // 넘겨받은 인계서가 아직 보내지지 않았다. 입력창이 비어 있으면(다른 기기에서 열었을 때 등) 서버에서 받아 채운다.
  const handoffFrom = room?.handoffDraftPending ? room.handoffFrom : undefined
  const [handoffInfo, setHandoffInfo] = useState<{ execId: string; source: HandoffSource } | null>(null)
  const handoffSource = handoffInfo?.execId === execId ? handoffInfo.source : null
  useEffect(() => {
    if (!handoffFrom || !execId) return
    let alive = true
    api
      .getHandoff(execId)
      .then((info) => {
        if (!alive || !info.incoming) return
        setHandoffInfo({ execId, source: info.incoming.source })
        // 입력 변경은 늘 드래프트에도 저장된다. 드래프트가 비어 있으면 입력창도 비어 있다.
        if (!drafts.get(sessionId).trim()) actions.editMessage(info.incoming.text, sessionId)
      })
      .catch(() => { /* 옛 서버이거나 일시 오류 — 안내 줄은 기본 문구로 둔다 */ })
    return () => {
      alive = false
    }
  }, [handoffFrom, execId, sessionId])
  const openQn = pendingQuestionnaire(s.convos[execId]) // 열린 질문지 → 카드 전송 줄이 화면 밖일 때 퀵바
  const pendingPerm = pendingPermission(s.convos[execId]) // 미해결 권한요청 → 컴포저 상단 Y/N 퀵바
  const busy = turn === 'running' || turn === 'requires_action'
  const limitProvider = s.sessions.find((x) => x.id === execId)?.provider
  const loading = !!s.loadingConvo[execId] // 초기 대화 로딩 중 — 입력/전송 차단(init 중 컨트롤 방지)
  // 글 칸 하나만 있으면 그 글 그대로(슬래시 판정). 코드 상자가 있으면 보낼 글자로 붙인 뒤 판정한다.
  const plain = soleText(blocks)
  const messageText = plain ?? serializeBlocks(blocks)
  // busy 중에도 전송 허용 — idle이면 즉시 전송, busy면 큐에 추가(다음 턴 자동 발사). 단 로딩 중엔 비활성. 첨부만도 전송 가능.
  const canSend = (messageText.trim().length > 0 || attach.length > 0) && pending.length === 0 && !loading
  const hasContent = messageText.trim().length > 0 || attach.length + pending.length > 0
  const stoppable = busy && !loading

  // 칸이 바뀐 뒤에 커서를 옮긴다. 상자가 방금 붙었을 때는 그 칸이 그려진 다음에 포커스한다.
  const fieldRefs = useRef(new Map<string, HTMLTextAreaElement>())
  const registerField = useCallback((id: string, el: HTMLTextAreaElement | null) => {
    if (el) fieldRefs.current.set(id, el)
    else fieldRefs.current.delete(id)
  }, [])
  const pendingFocus = useRef<{ id: string; at: number } | null>(null)
  const [focusTick, setFocusTick] = useState(0)
  const armFocus = (id: string, at: number) => {
    pendingFocus.current = { id, at }
    setFocusTick((n) => n + 1)
  }
  useLayoutEffect(() => {
    const req = pendingFocus.current
    if (!req) return
    const el = fieldRefs.current.get(req.id)
    if (!el) return
    pendingFocus.current = null
    el.focus()
    const at = Math.max(0, Math.min(req.at, el.value.length))
    el.setSelectionRange(at, at)
  }, [focusTick, blocks])

  // 파일 목록 → 첨부 추가(종류 분류·크기 필터는 lib, 개수 상한은 여기서). 붙여넣기·드롭·파일선택 공용.
  const addFiles = async (files: File[]) => {
    const gen = attachGen.current
    const slots = files.map((f) => ({ id: ++pendingSeq.current, name: f.name, image: classify(f) === 'image', heic: isHeic(f) }))
    setPending((prev) => [...prev, ...slots])
    const results = await Promise.all(files.map(parseFile))
    if (gen !== attachGen.current) return
    setPending((prev) => prev.filter((p) => !slots.some((x) => x.id === p.id)))
    const { parsed, rejected } = splitParsed(results.filter((_, i) => !cancelledPending.current.delete(slots[i].id)))
    let overflow = false
    setAttach((prev) => {
      const next = [...prev, ...parsed]
      if (next.length > MAX_ATTACH) overflow = true
      return next.slice(0, MAX_ATTACH)
    })
    if (rejected.length > 0) notifyRejected(rejected)
    else if (overflow) actions.showNotice({ title: t('composer.attachNote.overflow', { max: MAX_ATTACH }) })
  }
  // 첨부하지 못한 파일을 이름과 이유로 알린다. 많으면 앞의 몇 개만 적는다.
  const notifyRejected = (rejected: Rejected[]) => {
    const SHOWN = 3
    const lines = rejected.slice(0, SHOWN).map((r) => `${r.name}: ${t(`composer.attachNote.reason.${r.reason}`)}`)
    if (rejected.length > SHOWN) lines.push(t('composer.attachNote.more', { n: rejected.length - SHOWN }))
    actions.showNotice({ title: t('composer.attachNote.rejected'), message: lines.join('\n') })
  }
  const removeAttach = (i: number) => setAttach((prev) => prev.filter((_, j) => j !== i))
  const cancelPending = (id: number) => {
    cancelledPending.current.add(id)
    setPending((prev) => prev.filter((p) => p.id !== id))
  }
  // 긴 붙여넣기를 글자 파일 첨부로 더한다. 이름은 이미 붙여넣은 개수에 맞춰 번호를 붙인다.
  const addPastedText = (data: string) => {
    let overflow = false
    setAttach((prev) => {
      if (prev.length >= MAX_ATTACH) { overflow = true; return prev }
      const n = prev.filter((a) => a.pasted).length + 1
      return [...prev, { kind: 'text', name: pastedName(t('composer.attach.pastedName'), n), media_type: 'text/plain', data, pasted: true }]
    })
    if (overflow) actions.showNotice({ title: t('composer.attachNote.overflow', { max: MAX_ATTACH }) })
  }
  // 붙여넣은 글자 파일을 지우고 그 글을 마지막 글 칸 끝에 넣는다(빈 칸이면 그대로).
  const expandAttach = (i: number) => {
    const target = attach[i]
    if (!target || target.kind !== 'text') return
    setAttach((prev) => prev.filter((_, j) => j !== i))
    const last = [...blocks].reverse().find((block) => block.kind === 'text')
    if (!last || last.kind !== 'text') {
      const block = textBlock(target.data)
      commit([...blocks, block])
      armFocus(block.id, target.data.length)
      return
    }
    const value = last.value ? `${last.value}${last.value.endsWith('\n') ? '' : '\n'}${target.data}` : target.data
    commit(setBlockValue(blocks, last.id, value))
    armFocus(last.id, value.length)
  }
  const btn = s.coarsePointer ? 44 : 36 // 터치 타깃 ≥44(폰·아이패드), 마우스는 36 — 넓이가 아닌 입력수단으로 판정

  // 슬래시 메뉴 표시 판정 — 글 칸 하나의 내용이 "/명령어"(공백 전)일 때만. 이름 문법은 provider가 소유하므로 여기서 제한하지 않는다.
  const slashMatch = plain !== null ? /^\/([^/\s]*)$/.exec(plain) : null
  const slashQuery = slashMatch?.[1].toLowerCase() ?? ''
  const slashCmds = slashMatch
    ? SLASH_CMDS.filter((c) => c.name.toLowerCase().startsWith(slashQuery) || c.aliases.some((alias) => alias.toLowerCase().startsWith(slashQuery)))
    : []
  const showSlash = slashCmds.length > 0 && !slashClosed && !loading
  const sel = Math.min(slashSel, Math.max(0, slashCmds.length - 1))

  // 입력 영역 바깥(대화 화면·상단바 등)을 누르면 슬래시 메뉴를 닫는다. 입력칸 자체를 누른 것은 계속 쓰는 중이므로 놔둔다.
  //   Esc로 닫을 때와 같은 상태를 쓰므로, 다시 타이핑하면 메뉴가 도로 열린다.
  const slashBoxRef = useRef<HTMLDivElement>(null)
  useDismiss(slashBoxRef, () => setSlashClosed(true), showSlash)

  // @ 메뉴 — 두 메뉴가 동시에 열리지 않게 슬래시 메뉴가 우선이다. 맞는 파일이 없으면 그리지 않는다.
  const mentionBlock = mention ? blocks.find((b) => b.id === mention.blockId) : undefined
  const mentionLive = !!mention && mentionBlock?.kind === 'text' && mentionBlock.value[mention.start] === '@'
  const mentionRows = mentionLive && fileList?.id === execId ? rankFiles(fileList.files, mention.query).map((f) => {
    const cut = f.lastIndexOf('/')
    return { name: f, cmd: f.slice(cut + 1), arg: cut >= 0 ? f.slice(0, cut) : '', desc: '', title: f }
  }) : []
  const showMention = mentionRows.length > 0 && !showSlash && !loading
  const mentionIdx = Math.min(mentionSel, Math.max(0, mentionRows.length - 1))
  useDismiss(slashBoxRef, closeMention, showMention)
  // 두 메뉴는 함께 열리지 않으므로 칸마다 id 하나를 같이 쓴다.
  const menuId = useId()
  const menuBlockId = showSlash ? blocks[0]?.id : showMention ? mention?.blockId : undefined
  const activeOptionId = `${menuId}-${showSlash ? sel : mentionIdx}`
  const mentionOpen = mentionLive && !!execId
  useEffect(() => {
    if (!mentionOpen) return
    if (fetchedFor.current === execId) return
    fetchedFor.current = execId
    api.workspaceFiles(execId)
      .then((r) => { if (fetchedFor.current === execId) setFileList({ id: execId, files: r.files }) })
      .catch(() => { if (fetchedFor.current === execId) setFileList({ id: execId, files: [] }) }) // 실패해도 입력은 막지 않고 메뉴만 열지 않는다
  }, [mentionOpen, execId])

  // 세션 전환 시 그 세션의 드래프트를 로드(이전 세션 입력은 onChange로 이미 저장됨).
  useEffect(() => {
    if (idRef.current === sessionId) return
    idRef.current = sessionId
    pendingFocus.current = null
    setBlocks(decodeDraft(drafts.get(sessionId)))
    setAttach([]) // 첨부는 세션 전환 시 비움(휘발)
    setBriefMode(false)
    setScheduling(false)
    attachGen.current++
    setPending([])
    cancelledPending.current.clear()
    setSlashClosed(false)
    setSlashSel(0)
    closeMention()
    setBrowse({ cursor: null, draft: '' })
  }, [sessionId])

  // 입력 변경 — 로컬 state + 세션 드래프트 동시 갱신(키스트로크당 store set 안 함 → Stream 재렌더 회피).
  const commit = (next: ComposerBlock[]) => {
    setBlocks(next)
    drafts.set(sessionId, encodeDraft(next))
  }

  // 메시지 재전송·편집·전송 실패 복원 — 이 방의 미반영 목록을 순서대로 모두 넣고 지운다. 마운트 직후에도 돈다.
  const fills = s.composerFills[sessionId]
  /* eslint-disable react-hooks/set-state-in-effect -- 저장소에 쌓인 복원을 입력창 상태로 옮기는 일이다 */
  useEffect(() => {
    // 렌더 값이 아니라 지금 목록을 읽는다. 효과가 두 번 돌아도 두 번 넣지 않는다.
    const list = getState().composerFills[sessionId]
    if (!list?.length) return
    for (const fill of list) actions.consumeComposerFill(sessionId, fill.nonce)
    const draft = serializeBlocks(decodeDraft(drafts.get(sessionId)))
    const text = list.reduce((cur, fill) => (fill.append ? appendMention(cur, fill.text) : mergeRestored(cur, fill.text)), draft)
    let shown = blocks
    if (text !== draft) {
      shown = blocksFromMessage(text)
      commit(shown)
    }
    const last = [...shown].reverse().find((block) => block.kind === 'text')
    if (last) armFocus(last.id, last.value.length)
    if (list.some((fill) => fill.brief)) setBriefMode(true)
    // 이어 붙이기(append)는 첨부를 건드리지 않는다.
    const restored = list.filter((fill) => !fill.append).flatMap((fill): Attachment[] => [
      ...(fill.images ?? []).map((img) =>
        'ref' in img
          ? { kind: 'image' as const, name: 'image', media_type: img.media_type, data: '', ref: img.ref, url: api.attachmentUrl(execId, img.ref) }
          : { kind: 'image' as const, name: 'image', media_type: img.media_type, data: img.data, url: `data:${img.media_type};base64,${img.data}` },
      ),
      ...(fill.documents ?? []).map((doc) =>
        'ref' in doc
          ? { kind: 'pdf' as const, name: doc.name, media_type: doc.media_type, data: '', ref: doc.ref }
          : { kind: 'pdf' as const, name: doc.name, media_type: doc.media_type, data: doc.data },
      ),
      ...(fill.texts ?? []).map((tf) => ({
        kind: 'text' as const,
        name: tf.name,
        media_type: 'text/plain',
        data: tf.data,
      })),
    ])
    if (!restored.length) return
    if (attach.length + restored.length > MAX_ATTACH) actions.showNotice({ title: t('composer.attachNote.overflow', { max: MAX_ATTACH }) })
    setAttach((prev) => [...prev, ...restored].slice(0, MAX_ATTACH))
  }, [fills, sessionId]) // eslint-disable-line react-hooks/exhaustive-deps -- 새 복원이 생길 때만 돈다
  /* eslint-enable react-hooks/set-state-in-effect */

  // 떠 있는 입력창의 높이를 대화 칸(부모 .session-pane)에 --composer-h로 알린다. 여러 줄·첨부·승인 줄·칩으로
  //   높이가 바뀔 때마다 다시 잰다. 대화 칸의 아래 여백과 '맨 아래로' 버튼 위치가 이 값을 따른다(index.css).
  const outerRef = useRef<HTMLDivElement>(null)
  const [paneW, setPaneW] = useState(Infinity)
  const [paneH, setPaneH] = useState(Infinity)
  const chipsTight = paneW < CHIPS_TIGHT_W
  useLayoutEffect(() => {
    const el = outerRef.current
    const pane = el?.parentElement
    if (!el || !pane) return
    const apply = () => {
      const box = el.getBoundingClientRect()
      pane.style.setProperty('--composer-h', `${Math.ceil(box.height)}px`)
      setPaneW(box.width)
      setPaneH(pane.getBoundingClientRect().height)
    }
    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(el)
    ro.observe(pane)
    return () => {
      ro.disconnect()
      pane.style.removeProperty('--composer-h')
    }
  }, [])

  // 대화 칸 전체가 파일 끌어다 놓기 영역이다. 'Files'가 든 끌기에만 반응하고, 입력이 막힌 동안은 첨부하지 않는다.
  //   dragenter/dragleave는 자식 요소를 넘나들 때마다 쌍으로 오므로 깊이 카운터로 오버레이 깜빡임을 막는다.
  const [dropping, setDropping] = useState(false)
  const dropState = useRef({ addFiles, blocked: loading })
  dropState.current = { addFiles, blocked: loading }
  useEffect(() => {
    const pane = outerRef.current?.parentElement
    if (!pane) return
    let depth = 0
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth++
      if (!dropState.current.blocked) setDropping(true)
    }
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault() // 막지 않으면 브라우저가 놓은 파일을 열어 버린다
      if (e.dataTransfer) e.dataTransfer.dropEffect = dropState.current.blocked ? 'none' : 'copy'
    }
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDropping(false)
    }
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth = 0
      setDropping(false)
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (files.length && !dropState.current.blocked) void dropState.current.addFiles(files)
    }
    pane.addEventListener('dragenter', enter)
    pane.addEventListener('dragover', over)
    pane.addEventListener('dragleave', leave)
    pane.addEventListener('drop', drop)
    return () => {
      pane.removeEventListener('dragenter', enter)
      pane.removeEventListener('dragover', over)
      pane.removeEventListener('dragleave', leave)
      pane.removeEventListener('drop', drop)
    }
  }, [])

  // 전송/명령 처리 후 입력·드래프트·첨부 클리어.
  const reset = () => {
    commit([textBlock('')])
    setAttach([])
    setBriefMode(false)
    setScheduling(false)
    closeMention()
  }
  // 슬래시 메뉴에서 명령 선택 → "/model " 채우고 포커스(인자 입력 대기). 메뉴는 공백 때문에 자동 닫힘.
  const acceptSlash = (c: SlashCmd) => {
    const v = c.cmd + ' '
    const current = blocks[0]
    if (current?.kind === 'text' && blocks.length === 1) {
      commit(setBlockValue(blocks, current.id, v))
      armFocus(current.id, v.length)
    } else {
      const block = textBlock(v)
      commit([block])
      armFocus(block.id, v.length)
    }
    setSlashClosed(false)
    setSlashSel(0)
  }

  const pack = () => {
    const trimmed = messageText.trim()
    // 첨부를 종류별로 분리: 이미지→image 블록, PDF→document 블록, 텍스트/코드→texts(모델 입력에 붙이는 일은 서버가 한다).
    const imgs = attach.filter((a) => a.kind === 'image')
    const pdfs = attach.filter((a) => a.kind === 'pdf')
    const textFiles = attach.filter((a) => a.kind === 'text')
    const images: UserImage[] | undefined = imgs.length ? imgs.map(({ media_type, data, ref }) => (ref ? { media_type, ref } : { media_type, data })) : undefined
    const documents: UserDoc[] | undefined = pdfs.length ? pdfs.map(({ name, media_type, data, ref }) => (ref ? { name, media_type, ref } : { name, media_type, data })) : undefined
    const texts: TextAttachment[] | undefined = textFiles.length ? textFiles.map(({ name, data }) => ({ name, data })) : undefined
    return { finalText: trimmed, images, documents, texts }
  }
  // 보내는 순간 이 칸 알약의 글 줄 위치와 색을 비행표로 적는다. 새 말풍선이 처음 그려질 때 이 자리에서 날아간다(chatFlight.ts).
  //   글 칸을 지우기(reset) 전에 불러야 위치가 맞다. 나눈 화면에서도 자기 칸 입력창만 본다.
  //   글이 없거나(첨부만) 코드 상자가 섞였거나 인계서 카드로 그려지면 말풍선 모양이 달라 날리지 않는다 — 제자리에서 떠오른다.
  const launch = (text: string) => {
    const box = outerRef.current?.querySelector<HTMLElement>('.composer-box')
    if (!box || !text || text.includes('```') || handoffFrom || prefersReducedMotion()) return
    const b = box.getBoundingClientRect()
    const ta = box.querySelector('textarea')?.getBoundingClientRect()
    // 알약 전체 폭에서, 글을 친 줄 높이만큼(최소 40px)이 말풍선이 되어 떨어져 나간다.
    const top = ta ? Math.max(b.top, ta.top - 10) : b.top
    const height = Math.max(40, Math.min(b.bottom, ta ? ta.bottom + 10 : b.bottom) - top)
    armFlight([...new Set([execId, sessionId])], text, { left: b.left, top, width: b.width, height }, getComputedStyle(box).backgroundColor)
  }
  // 위로 스크롤해 있으면 이 칸 대화 목록을 먼저 바닥까지 내린 뒤 비행·전송한다. 내려가는 동안(waiting) 중복 전송을 막는다.
  const waiting = useRef<(() => void) | null>(null)
  useEffect(() => () => waiting.current?.(), []) // 칸이 닫히거나 세션이 바뀌면(key 교체) 예약된 전송을 취소
  const deliver = (finalText: string, images?: UserImage[], documents?: UserDoc[], asBrief = false, texts?: TextAttachment[]) => {
    const go = () => {
      waiting.current = null
      launch(finalText)
      // idle이면 즉시 전송, 진행 중(running·카드 대기·압축 같은 명령 작업)이면 큐에 쌓아 다음 턴에 순차 자동 전송.
      if (finalText.trim()) rememberPrompt(sessionId, finalText)
      if (turn === 'idle') void actions.send(finalText, images, documents, sessionId, asBrief, texts)
      else actions.enqueue(finalText, images, documents, sessionId, asBrief, texts)
      setBrowse({ cursor: null, draft: '' })
      reset()
    }
    const list = outerRef.current?.closest('[data-split-pane]')?.querySelector<HTMLElement>('.stream-scroll') ?? null
    waiting.current = scrollThenRun(list, go, BOTTOM_PX)
  }
  const submit = () => {
    const trimmed = messageText.trim()
    if ((!trimmed && attach.length === 0) || pending.length > 0 || loading || waiting.current) return // 텍스트·이미지 둘 다 없거나 로딩 중이거나 바닥으로 내려가는 중이면 차단
    setSent((n) => n + 1)
    // 코드 상자가 섞여 있으면 슬래시 명령으로 보지 않는다. 글 전체가 명령일 때만 실행한다.
    const slash = plain !== null && trimmed ? parseSlashCommand(trimmed, SLASH_CMDS) : null
    // 별칭은 첨부 여부와 상관없이 이번 글만 브리프다. 보낸 뒤에는 갈래가 남지 않는다.
    if (slash?.brief) {
      const packed = pack()
      deliver(packed.finalText, packed.images, packed.documents, true, packed.texts)
      return
    }
    // 슬래시 명령은 첨부 없을 때만. 이름의 의미는 화면이 해석하지 않고 공통 실행 API로 넘긴다.
    if (attach.length === 0 && slash) {
      if (slash.uiAction) {
        actions.runSlashUiAction(slash.uiAction, slash.arguments, sessionId)
        reset()
        return
      }
      // 같은 명령이 아직 실행 중이면 저장소가 알림만 띄운다. 입력한 글은 남긴다.
      const blocked = !slash.startsTurn && busyWith(s, commandKey(execId, slash.name))
      void actions.executeCommand(slash.name, slash.arguments, slash.startsTurn, sessionId)
      if (!blocked) reset()
      return
    }
    const packed = pack()
    deliver(packed.finalText, packed.images, packed.documents, briefMode, packed.texts)
  }
  // 갈래는 입력 전체를 요구로 보낸다. 슬래시 명령으로 실행하지 않고, 다음 글에 남지 않는다.
  const submitBrief = () => {
    const trimmed = messageText.trim()
    if ((!trimmed && attach.length === 0) || pending.length > 0 || loading || waiting.current) return
    setSent((n) => n + 1)
    const packed = pack()
    deliver(packed.finalText, packed.images, packed.documents, true, packed.texts)
  }

  // 접힌 코드 상자로 커서를 옮기면 먼저 펼친다. 칸이 그려진 뒤에 포커스한다.
  const moveTo = (id: string, at: number) => {
    const target = blocks.find((block) => block.id === id)
    if (target?.kind === 'code' && target.collapsed) commit(toggleCodeCollapsed(blocks, id))
    armFocus(id, at)
  }
  const moveEdge = (id: string, key: string, el: HTMLTextAreaElement) => {
    if (el.selectionStart !== el.selectionEnd) return false
    if (key === 'ArrowUp' && el.selectionStart === 0) {
      const prev = neighborBlock(blocks, id, -1)
      if (!prev) return false
      moveTo(prev.id, prev.value.length)
      return true
    }
    if (key === 'ArrowDown' && el.selectionStart === el.value.length) {
      const next = neighborBlock(blocks, id, 1)
      if (!next) return false
      moveTo(next.id, 0)
      return true
    }
    return false
  }

  // 고른 파일 경로로 `@검색어`를 바꾼다. 모델이 경로를 그대로 읽을 수 있게 `@`는 넣지 않는다.
  const acceptMention = (path: string) => {
    if (!mention || mentionBlock?.kind !== 'text') return
    const end = mention.start + 1 + mention.query.length
    const text = /\s/.test(path) ? `"${path}"` : path // 공백이 든 경로는 어디서 끝나는지 알 수 있게 따옴표로 감싼다
    const v = mentionBlock.value.slice(0, mention.start) + text + ' ' + mentionBlock.value.slice(end)
    commit(setBlockValue(blocks, mentionBlock.id, v))
    armFocus(mentionBlock.id, mention.start + text.length + 1)
    closeMention()
  }

  // ── textarea 이벤트 핸들러 ──
  // 클로저는 매 렌더 최신 state를 담지만, ref로 안정 식별자를 memo 자식에 넘긴다 → 스트리밍 리렌더로 textarea가 재조정되지 않음.
  const onTextChange = (id: string, value: string) => {
    commit(setBlockValue(blocks, id, value))
    setBrowse({ cursor: null, draft: '' })
    setSlashClosed(false) // 다시 타이핑하면 메뉴 재오픈
    setSlashSel(0)
    const el = fieldRefs.current.get(id)
    const m = el ? mentionAt(value, el.selectionStart) : null
    if (m) setMention({ blockId: id, ...m })
    else closeMention()
    setMentionSel(0)
  }
  const recall = (text: string, next: HistoryBrowse, at: number) => {
    const only = textBlock(text)
    commit([only])
    setBrowse(next)
    armFocus(only.id, at)
  }
  const appendSpoken = (spoken: string) => {
    const chunk = spoken.trim()
    if (!chunk) return
    const focused = blocks.find((block) => block.kind === 'text' && fieldRefs.current.get(block.id) === document.activeElement)
    const target = focused ?? [...blocks].reverse().find((block) => block.kind === 'text')
    if (!target || target.kind !== 'text') return
    const value = target.value.trim() ? `${target.value.replace(/\s+$/, '')} ${chunk}` : chunk
    commit(setBlockValue(blocks, target.id, value))
    armFocus(target.id, value.length)
  }
  const onCodeChange = (id: string, value: string) => commit(setBlockValue(blocks, id, value))
  const onToggleCode = (id: string) => commit(toggleCodeCollapsed(blocks, id))
  const onPasteTA = (id: string, e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    // 클립보드의 파일은 종류를 가리지 않고 넘긴다. 못 쓰는 종류는 parseFiles가 거르고 안내한다.
    const files = Array.from(e.clipboardData.items)
      .filter((it) => it.kind === 'file')
      .map((it) => it.getAsFile())
      .filter((f): f is File => !!f)
    // 코드 상자 안은 사람이 일부러 코드를 넣는 자리라 긴 글도 그대로 붙인다(첨부로 바꾸지 않는다).
    const inCode = blocks.find((block) => block.id === id)?.kind === 'code'
    const text = inCode ? '' : e.clipboardData.getData('text/plain')
    const decision = pasteDecision(text, files.length > 0)
    if (decision === 'files') { e.preventDefault(); void addFiles(files) }
    else if (decision === 'attach') { e.preventDefault(); addPastedText(text) }
    else if (decision === 'tooLarge') { e.preventDefault(); actions.showNotice({ title: t('composer.attach.pasteTooLarge') }) }
  }
  // 글 칸과 코드 상자가 같은 단축키를 쓴다. 진행 중이면 대기열에 넣은 뒤 그 턴을 멈추고 바로 보낸다.
  const onCtrlEnter = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.nativeEvent.isComposing) return false
    e.preventDefault()
    if (loading) return true
    // 대기 메시지를 이미 지금 보내는 중이면 새 글은 줄에만 넣는다. 두 번째 지금 보내기는 저장소가 막는다.
    if (turn === 'running' || s.flushingQueued[execId]) {
      if (!canSend && queuedFor(s, execId).length === 0) return true
      if (canSend) {
        const packed = pack()
        if (packed.finalText.trim()) rememberPrompt(sessionId, packed.finalText)
        launch(packed.finalText)
        actions.enqueue(packed.finalText, packed.images, packed.documents, sessionId, briefMode, packed.texts)
        reset()
      }
      void actions.sendQueuedNow(execId)
      return true
    }
    if (!canSend && queuedFor(s, execId).length > 0) {
      void actions.sendQueuedNow(execId)
      return true
    }
    submit()
    return true
  }
  const onTextKeyDown = (id: string, e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // @ 파일 메뉴 열림 중 키 처리 — 슬래시 메뉴와 같다(IME 조합 중에는 가로채지 않는다).
    if (showMention && !e.nativeEvent.isComposing) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setMentionSel((mentionIdx + 1) % mentionRows.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setMentionSel((mentionIdx - 1 + mentionRows.length) % mentionRows.length)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        closeMention()
        return
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault()
        acceptMention(mentionRows[mentionIdx].name)
        return
      }
    }
    // 슬래시 메뉴 열림 중 키 처리(IME 조합 중 제외) — ↑↓ 이동, Enter/Tab 채우기, Esc 닫기.
    if (showSlash && !e.nativeEvent.isComposing) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSlashSel((sel + 1) % slashCmds.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSlashSel((sel - 1 + slashCmds.length) % slashCmds.length)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setSlashClosed(true)
        return
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault()
        acceptSlash(slashCmds[sel])
        return
      }
    }
    const el = e.currentTarget
    // ``` 또는 ~~~ 만 있는 줄에서 Shift+Enter 는 줄바꿈 대신 코드 상자를 연다.
    if (e.key === 'Enter' && e.shiftKey && !e.nativeEvent.isComposing && el.selectionStart === el.selectionEnd) {
      const opened = openCodeAt(blocks, id, el.selectionStart)
      if (opened) {
        e.preventDefault()
        commit(opened.blocks)
        armFocus(opened.focusId, opened.focusAt)
        return
      }
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
      if (moveEdge(id, e.key, el)) {
        e.preventDefault()
        return
      }
      const index = blocks.findIndex((block) => block.id === id)
      const block = blocks[index]
      if (block?.kind === 'text' && index === 0 && !showSlash && !showMention) {
        if (e.key === 'ArrowUp' && el.selectionStart === 0 && (messageText.trim() === '' || browse.cursor != null)) {
          const next = browseUp(promptsFor(sessionId), browse, el.value)
          if (next) {
            e.preventDefault()
            recall(next.text, next.state, 0)
            return
          }
        }
        if (e.key === 'ArrowDown' && browse.cursor != null && el.selectionStart === el.value.length) {
          const next = browseDown(promptsFor(sessionId), browse)
          if (next) {
            e.preventDefault()
            recall(next.text, next.state, next.text.length)
            return
          }
        }
      }
    }
    if (onCtrlEnter(e)) return
    // IME(한글 등) 조합 중 Enter는 글자 확정용 → 전송 금지. Shift+Enter는 줄바꿈.
    // 모바일 디자인(좁은 화면)에서는 Enter도 줄바꿈이다. 보내기는 단추로 한다. 데스크탑 디자인이면 입력수단과 무관하게 Enter가 전송이다.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !s.isNarrow) {
      e.preventDefault()
      submit()
    }
  }
  const onCodeKeyDown = (id: string, e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (onCtrlEnter(e)) return
    if (e.nativeEvent.isComposing) return
    const el = e.currentTarget
    const caret = el.selectionStart === el.selectionEnd
    // 상자 안에서는 Enter 도 줄바꿈이다. 닫는 표시 줄의 Shift+Enter 만 상자를 끝낸다.
    if (e.key === 'Enter' && e.shiftKey && caret) {
      const closed = closeCodeAt(blocks, id, el.selectionStart)
      if (closed) {
        e.preventDefault()
        commit(closed.blocks)
        armFocus(closed.focusId, closed.focusAt)
      }
      return
    }
    if (e.key === 'Backspace' && caret && el.value === '' && el.selectionStart === 0) {
      const removed = removeEmptyCode(blocks, id)
      if (removed) {
        e.preventDefault()
        commit(removed.blocks)
        armFocus(removed.focusId, removed.focusAt)
      }
      return
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && moveEdge(id, e.key, el)) {
      e.preventDefault()
    }
  }
  // ref로 최신 핸들러 보관 → 아래 stable 래퍼는 식별자가 영구 고정(memo 자식이 콜백 identity로 리렌더되지 않음).
  //   그리기 중에 ref를 바꾸면 린트가 막으므로, 그린 뒤에 최신 핸들러로 갈아끼운다. 키 입력은 그 이후다.
  const handlersRef = useRef({ onTextChange, onCodeChange, onTextKeyDown, onCodeKeyDown, onPasteTA, onToggleCode })
  useEffect(() => {
    handlersRef.current = { onTextChange, onCodeChange, onTextKeyDown, onCodeKeyDown, onPasteTA, onToggleCode }
  })
  const stableTextChange = useCallback((id: string, value: string) => handlersRef.current.onTextChange(id, value), [])
  const stableCodeChange = useCallback((id: string, value: string) => handlersRef.current.onCodeChange(id, value), [])
  const stableTextKey = useCallback((id: string, e: React.KeyboardEvent<HTMLTextAreaElement>) => handlersRef.current.onTextKeyDown(id, e), [])
  const stableCodeKey = useCallback((id: string, e: React.KeyboardEvent<HTMLTextAreaElement>) => handlersRef.current.onCodeKeyDown(id, e), [])
  const stablePaste = useCallback((id: string, e: React.ClipboardEvent<HTMLTextAreaElement>) => handlersRef.current.onPasteTA(id, e), [])
  const stableToggle = useCallback((id: string) => handlersRef.current.onToggleCode(id), [])

  // 알약의 빈 곳을 누르면 마지막 글 칸에 커서를 둔다(끝으로).
  const focusLastText = () => {
    const last = [...blocks].reverse().find((block) => block.kind === 'text')
    if (last) armFocus(last.id, last.value.length)
  }

  // 빈 화면의 '브리프로 시작' — 신호의 id는 실행 id라 방 id로 그려진 칸도 받는다.
  const briefReq = s.composerBrief
  useSignal(briefReq && (briefReq.id === sessionId || briefReq.id === execId) ? briefReq.nonce : undefined, () => {
    setBriefMode(true)
    focusLastText()
  })

  // placeholder — 문자열이라 memo 얕은비교로 값이 실제 바뀔 때(로딩·턴 전환)만 textarea 갱신.
  const placeholder = loading
    ? t('composer.placeholder.loading')
    : // 모바일은 입력칸이 좁아(특히 busy 시 Stop 버튼과 공유) 긴 안내가 2줄로 감김 → 짧은 1줄 문구로.
      s.isNarrow
      ? turn === 'requires_action' || turn === 'running' || turn === 'operation'
        ? t('composer.placeholder.queueShort')
        : t('composer.placeholder.messageShort')
      : turn === 'operation'
        ? t('composer.placeholder.operation')
        : turn === 'requires_action'
        ? t('composer.placeholder.requiresAction')
        : turn === 'running'
          ? t('composer.placeholder.running')
          : t('composer.placeholder.idle')

  return (
    // 재설계 4단계: 붙박이 띠 대신 대화 칸 바닥에 뜬 유리 알약이다. 바깥 틀은 투명하고 누름을 통과시킨다(index.css .aether-composer).
    //   높이를 재서 --composer-h로 대화 칸에 알린다 — 마지막 글과 '맨 아래로' 버튼이 이 알약 밑에 숨지 않게 한다.
    <div ref={outerRef} className="aether-composer">
      {dropping && !loading && outerRef.current?.parentElement && createPortal(
        <div
          className="scrim-in"
          aria-hidden="true"
          style={{ position: 'absolute', inset: 0, zIndex: Z.inApp.picker, pointerEvents: 'none', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, background: alpha.tint(0.14), border: `2px dashed ${C.tint}`, borderRadius: 'inherit', color: C.tint, fontSize: 15, fontWeight: 600 }}
        >
          <Upload size={28} />
          {t('composer.attach.dropHere')}
        </div>,
        outerRef.current.parentElement,
      )}
      <div
        className="mx-auto flex flex-col"
        style={{
          maxWidth: 760,
          width: '100%',
          minWidth: 0, // 자식 행이 뷰포트를 넘겨 우측(전송버튼)이 잘리지 않게 shrink 허용
          gap: 8,
          paddingLeft: `max(${s.isNarrow ? 10 : 16}px, env(safe-area-inset-left))`,
          paddingRight: `max(${s.isNarrow ? 10 : 16}px, env(safe-area-inset-right))`,
          paddingBottom: `max(${s.isNarrow ? 10 : 14}px, env(safe-area-inset-bottom))`,
        }}
      >
        {pendingPerm && !loading && <PermissionQuickBar perm={pendingPerm} isNarrow={s.isNarrow} seq={s.convos[execId]?.find((e) => e.kind === 'permission_request' && e.req.id === pendingPerm.id)?.seq} sessionId={sessionId} />}
        {openQn && !loading && <QuestionnaireQuickBar id={openQn.id} isNarrow={s.isNarrow} />}
        {handoffFrom && !loading && <HandoffNote fromId={handoffFrom} source={handoffSource} />}
        {scheduling && !loading && (
          <ScheduleMessageBar
            execId={execId}
            provider={limitProvider}
            initialText={messageText.trim()}
            onSaved={(savedText) => {
              setScheduling(false)
              if (messageText.trim() && savedText === messageText.trim() && attach.length === 0 && pending.length === 0) reset()
            }}
            onClose={() => setScheduling(false)}
          />
        )}
        {!scheduling && room?.autoResume && <AutoResumeBar plan={room.autoResume} sessionId={sessionId} execId={execId} />}
        <BackgroundAnnouncer count={bgTasks.length} />
        <BackgroundTasksStrip
          tasks={bgTasks}
          canStop={active?.backgroundCanStop === true}
          stopping={bgStopping}
          onStop={stopBgTask}
          onStopAll={() => bgTasks.forEach((x) => !bgStopping.has(x.id) && stopBgTask(x.id))}
          isNarrow={s.isNarrow}
        />
        {active && (s.isNarrow || chipsTight) && s.limitWarning && limitProvider && (
          <LimitChip strip sessionId={execId} provider={limitProvider} busy={busy} />
        )}
        {/* 500px 미만 좁은 칸과 폰은 아랫줄의 단일 요약 칩을 쓰므로 별도 칩 줄을 띄우지 않는다. */}
        <div ref={slashBoxRef} style={{ position: 'relative' }}>
          {showSlash && <SlashMenu id={menuId} label={t('composer.slash.list')} cmds={slashCmds} sel={sel} onHover={setSlashSel} onPick={acceptSlash} />}
          {showMention && <SlashMenu id={menuId} label={t('composer.mention.list')} cmds={mentionRows} sel={mentionIdx} onHover={setMentionSel} onPick={(r) => acceptMention(r.name)} />}
          {/* 알약 하나가 두 줄이다. 윗줄은 글 칸이 폭을 다 쓰고, 아랫줄 왼쪽에 ＋, 오른쪽에 마이크·중단·전송이 있다.
              한때 이 버튼들이 글 칸과 한 줄에 있어서 폰에서는 글 칸이 손가락 두 개 폭으로 줄었다(2026-10-06 사용자 판단).
              첨부 미리보기는 알약 안 맨 위에 붙는다. 대화 칸 어디에 파일을 끌어 놓아도 첨부된다(칸 전체 리스너는 위의 outerRef 효과). */}
          <div
            className="composer-box flex flex-col"
            style={{ padding: 6, minWidth: 0 }}
          >
            {briefMode && (
              <button
                type="button"
                data-brief-chip
                onClick={() => { setBriefMode(false); focusLastText() }}
                aria-label={t('composer.brief.off')}
                title={t('composer.brief.off')}
                className="press hit-44 relative inline-flex items-center self-start"
                style={{ gap: 6, height: 28, margin: '2px 2px 4px', padding: '0 10px', borderRadius: R.full, border: 'none', background: C.tintSoft, color: C.label, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
              >
                <ListChecks size={14} aria-hidden style={{ color: C.tint }} />
                {t('composer.brief.chip')}
                <X size={14} aria-hidden style={{ color: C.label2 }} />
              </button>
            )}
            {(attach.length > 0 || pending.length > 0) && <AttachmentPreview items={attach} pending={pending} onRemove={removeAttach} onCancelPending={cancelPending} onExpand={expandAttach} />}
            {/* 여백을 눌러도 마지막 글 칸이 켜진다. hit-44-under = 넓힌 누름 범위를 글 칸 밑에 깐다(index.css). */}
            <div
              className="hit-44 hit-44-under flex flex-col justify-center"
              style={{ minHeight: 36, padding: '4px 8px 2px', minWidth: 0, cursor: 'text', gap: 2 }}
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) focusLastText()
              }}
            >
              {blocks.map((block) =>
                block.kind === 'code' ? (
                  <ComposerCodeBox
                    key={block.id}
                    block={block}
                    disabled={loading}
                    register={registerField}
                    collapseLabel={t('composer.code.collapse')}
                    expandLabel={t('composer.code.expand')}
                    copyLabel={t('composer.code.copy')}
                    copiedLabel={t('composer.code.copied')}
                    onChange={stableCodeChange}
                    onKeyDown={stableCodeKey}
                    onPaste={stablePaste}
                    onToggle={stableToggle}
                  />
                ) : (
                  <ComposerTextarea
                    key={block.id}
                    blockId={block.id}
                    register={registerField}
                    value={block.value}
                    disabled={loading}
                    placeholder={blocks.length === 1 ? placeholder : ''}
                    maxHeight={paneH < SHORT_PANE_H ? SHORT_PANE_TA : MAX_TA_HEIGHT}
                    minHeight={blocks.some((item) => item.kind === 'code') && block.value === '' ? 22 : 0}
                    onChange={stableTextChange}
                    onKeyDown={stableTextKey}
                    onPaste={stablePaste}
                    sendOnEnter={!s.isNarrow}
                    menuId={block.id === menuBlockId ? menuId : undefined}
                    activeOptionId={block.id === menuBlockId ? activeOptionId : undefined}
                  />
                ),
              )}
            </div>
            {/* 아랫줄. 터치 기기는 버튼 자체가 44라 간격 4로 충분하고, 마우스 좁은 창은 36 버튼의 44 누름 범위가 겹치지 않게 8을 둔다.
                빈 곳을 눌러도 글 칸이 켜진다. 좁은 화면의 한도 경고는 위쪽 별도 줄로 빼 요약 칩과 겹치지 않게 한다. */}
            <div
              className="flex items-center"
              style={{ gap: s.coarsePointer ? 4 : s.isNarrow ? 8 : 2, minWidth: 0, cursor: 'text' }}
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) {
                  e.preventDefault()
                  focusLastText()
                }
              }}
            >
              <ComposerPlusMenu
                attachDisabled={loading || attach.length + pending.length >= MAX_ATTACH}
                size={btn}
                onFiles={(files) => void addFiles(files)}
                onBrowse={() => actions.openFileViewer(execId)}
                briefMode={briefMode}
                onToggleBrief={() => { setBriefMode((v) => !v); focusLastText() }}
                scheduleDisabled={loading}
                onSchedule={() => setScheduling(true)}
              />
              {/* 칸 수와 관계없이 같은 자리에 모델·강도·권한 칩을 둔다. 500px 미만과 폰은 요약 칩(권한 글자 상시 노출)으로 묶는다. */}
              {active && (s.isNarrow || chipsTight) && (
                <ComposerSummaryChip roomId={sessionId} />
              )}
              {active && !s.isNarrow && !chipsTight && (
                <>
                  <ModelPicker roomId={sessionId} direction="up" />
                  <EffortPicker roomId={sessionId} direction="up" />
                  <PermissionPicker roomId={sessionId} direction="up" />
                </>
              )}
              {active && !s.isNarrow && (!!s.loadingConvo[execId] || ctxStateOf(s.convos[execId]).known) && (paneW >= USAGE_MIN_W || (ctxOf(s.convos[execId]) ?? 0) >= CTX_WARN_PCT) && (
                <span style={{ display: 'inline-flex', flexShrink: 0, padding: '0 6px' }}>
                  <UsageChip items={s.convos[execId]} loading={!!s.loadingConvo[execId]} compact />
                </span>
              )}
              {active && !s.isNarrow && !chipsTight && s.limitWarning && limitProvider && (
                <LimitChip sessionId={execId} provider={limitProvider} busy={busy} />
              )}
              <div
                className="flex shrink-0 items-center"
                style={{ marginLeft: 'auto', gap: s.coarsePointer ? 4 : s.isNarrow ? 8 : 2 }}
              >
                <MicButton disabled={loading} size={btn} onText={appendSpoken} />
                {/* 전송과 중단은 한 자리를 나눠 쓴다. 일하는 중에는 중단만 있다가, 글을 적으면 중단이 왼쪽으로 비켜나고 전송이 나온다. */}
                <div className="send-slot" data-stop={stoppable || undefined} data-send={!stoppable || hasContent || undefined} style={{ '--btn': `${btn}px` } as CSSProperties}>
                  {stoppable && <span className="send-slot-stop"><InterruptButton sessionId={sessionId} size={btn} /></span>}
                  <span className="send-slot-send" inert={stoppable && !hasContent}>
                    <SendButton enabled={canSend} size={btn} sent={sent} onClick={submit} onSendBrief={submitBrief} onSchedule={() => setScheduling(true)} />
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
