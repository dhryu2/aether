// 터미널 창 — 세션을 터미널 화면으로 보여 주고 입력을 보낸다. 지연 로딩되는 별도 묶음이라 default export다.
//   출력은 서버가 SSE 한 줄기로 보내고, 입력·크기·확인(ack)은 REST로 보낸다. 규칙은 lib/terminal.ts.
import { useEffect, useRef, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebglAddon } from '@xterm/addon-webgl'
import '@xterm/xterm/css/xterm.css'
import { api } from '../../lib/api'
import { createAckCounter, createInputQueue, createOutputFlow, createHangulInput, createTouchScroll, newClientId, parseStreamMessage } from '../../lib/terminal'
import { reconnectAfterRefresh } from '../../lib/sessionRefresh'
import { openSse, type SseHandle } from '../../lib/sseTransport'
import { applyCtrl, specialKeyBytes, type SpecialKey } from '../../lib/terminalKeys'
import { buildTerminalTheme } from '../../lib/terminalTheme'
import { startTerminalMeasure } from '../../lib/terminalMeasure'
import { safeHttpUrl } from '../../lib/updateNotice'
import { getEffectiveTheme, useEffectiveTheme } from '../../lib/theme'
import { actions, useStore } from '../../lib/store'
import { errMsg } from '../../lib/errors'
import { useT } from '../../lib/i18n'
import { C, R } from '../../design/tokens'
import { Button } from '../ui'
import { TerminalKeys } from './TerminalKeys'

const FONT = "ui-monospace, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace"
const CLAIM_WINDOW_MS = 500

const readVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name)

const URL_RE = /https?:\/\/[^\s<>"'`\u0000-\u001f]+/g

function trimUrlTail(raw: string): string {
  let out = raw
  while (out.length > 0 && /[.,;:!?)]$/.test(out)) {
    if (out.endsWith(')') && (out.match(/\(/g)?.length ?? 0) >= (out.match(/\)/g)?.length ?? 0)) break
    out = out.slice(0, -1)
  }
  return out
}

export type TerminalPaneProps = {
  /** 세션 터미널 뷰일 때 세션 ID. basePath를 직접 넘기면 생략한다. */
  sessionId?: string
  /** 서버 터미널처럼 세션 밖 경로를 쓸 때의 기본 경로(예: `/api/server-terminal`). */
  basePath?: string
  /** 이미 시작 요청에 쓴 clientId가 있으면 그대로 이어 쓴다. */
  clientId?: string
  /** 미참여 기기가 다시 참여할 때 호출한다. 없으면 세션 터미널 시작을 부른다. */
  onJoin?: (clientId: string, cols: number, rows: number) => Promise<unknown>
  /** 터미널 프로세스가 끝났을 때 호출한다. */
  onExit?: () => void
  /** 모달 안에 꽉 차게 넣을 때 바깥 여백과 테두리를 뺀다. */
  flush?: boolean
}

export default function TerminalPane({ sessionId, basePath, clientId: fixedClientId, onJoin, onExit, flush }: TerminalPaneProps) {
  const endpoint = basePath ?? `/api/sessions/${sessionId ?? ''}/terminal`
  const hintId = sessionId ? `terminal-hint-${sessionId}` : 'terminal-hint-server'
  const onJoinRef = useRef(onJoin)
  onJoinRef.current = onJoin
  const onExitRef = useRef(onExit)
  onExitRef.current = onExit
  const s = useStore()
  const t = useT()
  const mode = useEffectiveTheme()
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const narrowRef = useRef(s.isNarrow)
  const coarseRef = useRef(s.coarsePointer)
  const [reconnecting, setReconnecting] = useState(false)
  const [needJoin, setNeedJoin] = useState(false)
  const joinRef = useRef<(() => Promise<unknown>) | null>(null)
  const [joining, setJoining] = useState(false)
  const [claiming, setClaiming] = useState(false)
  const [dropped, setDropped] = useState(false)
  const [ctrlOn, setCtrlOn] = useState(false)
  const [otherOwner, setOtherOwner] = useState(false)
  // 키 줄·크기 맞추기 버튼이 효과 안의 큐·창을 쓰기 위한 통로
  const keyRef = useRef<{ key(k: SpecialKey): void; paste(): void; ctrl(): void; claimSize(): Promise<unknown> } | null>(null)
  const ctrlRef = useRef(false)
  const [pasteDenied, setPasteDenied] = useState(false)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const clientId = fixedClientId ?? newClientId()
    const coarse = coarseRef.current
    const term = new Terminal({
      fontFamily: FONT,
      fontSize: narrowRef.current ? 12 : 13,
      lineHeight: 1.2,
      fontWeightBold: 600,
      cursorBlink: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      minimumContrastRatio: 4.5,
      scrollback: 2000,
      allowProposedApi: true, // 유니코드 11 폭 계산에 필요하다
      theme: buildTerminalTheme(readVar, getEffectiveTheme()),
    })
    termRef.current = term
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new Unicode11Addon())
    term.unicode.activeVersion = '11'
    term.open(host)
    // 데스크탑만 GPU 렌더러를 쓴다. 못 쓰거나 그림 문맥을 잃으면 기본(DOM) 렌더러로 남는다.
    if (!coarse) {
      try {
        const gl = new WebglAddon()
        gl.onContextLoss(() => gl.dispose())
        term.loadAddon(gl)
      } catch { /* 기본 렌더러로 계속한다 */ }
    }

    const linkDisp = term.registerLinkProvider({
      provideLinks(lineNumber, callback) {
        const line = term.buffer.active.getLine(lineNumber - 1)
        if (!line) { callback(undefined); return }
        // 줄 바꿈으로 이어진 긴 URL(OAuth 주소 등)을 붙여서 읽는다.
        let startIdx = lineNumber - 1
        while (startIdx > 0 && term.buffer.active.getLine(startIdx)?.isWrapped) startIdx--
        let endIdx = lineNumber - 1
        while (term.buffer.active.getLine(endIdx + 1)?.isWrapped) endIdx++
        const parts: { y: number; text: string }[] = []
        for (let y = startIdx; y <= endIdx; y++) {
          const l = term.buffer.active.getLine(y)
          if (!l) break
          parts.push({ y: y + 1, text: l.translateToString(y === endIdx) })
        }
        const full = parts.map((p) => p.text).join('')
        const links: { range: { start: { x: number; y: number }; end: { x: number; y: number } }; text: string; activate: () => void }[] = []
        const posAt = (offset: number) => {
          let rem = offset
          for (const p of parts) {
            if (rem < p.text.length) return { x: rem + 1, y: p.y }
            rem -= p.text.length
          }
          const last = parts[parts.length - 1]
          return { x: Math.max(1, last.text.length), y: last.y }
        }
        for (const m of full.matchAll(URL_RE)) {
          const raw = trimUrlTail(m[0])
          const safe = safeHttpUrl(raw)
          if (!safe || m.index === undefined) continue
          const start = posAt(m.index)
          const end = posAt(m.index + raw.length - 1)
          links.push({
            range: { start, end },
            text: raw,
            activate: () => { window.open(safe, '_blank', 'noopener,noreferrer') },
          })
        }
        callback(links.length ? links : undefined)
      },
    })

    const measure = startTerminalMeasure()
    const acker = createAckCounter({ post: (n) => void api.terminalAckAt(endpoint, clientId, n).catch(() => {}) })
    let droppedTimer: ReturnType<typeof setTimeout> | undefined
    const queue = createInputQueue({
      post: (seq, data, claim) => api.terminalInputAt(endpoint, clientId, seq, data, claim),
      onDropped: () => {
        setDropped(true)
        clearTimeout(droppedTimer)
        droppedTimer = setTimeout(() => setDropped(false), 5000)
      },
    })

    // 사람이 직접 친 입력인지 가른다. 최근 500ms 안에 키·붙여넣기·한글 조합 끝이 없었다면 xterm의 자동 응답으로 본다.
    let lastUserAt = -Infinity
    const touch = () => { lastUserAt = performance.now() }
    const onKeydown = () => { touch(); measure?.keydown() }
    host.addEventListener('keydown', onKeydown, true)
    host.addEventListener('paste', touch, true)
    host.addEventListener('compositionend', touch, true)
    // 손가락 끌기: TUI가 마우스를 받으면 휠 신호로 넘기고, 아니면 지나간 줄을 스크롤한다.
    const swipe = createTouchScroll(() => host.clientHeight / Math.max(1, term.rows))
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) swipe.start(e.touches[0].clientY, e.touches[0].identifier)
      else swipe.end()
    }
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) { swipe.end(); return }
      const t0 = e.touches[0]
      const lines = swipe.move(t0.clientY, t0.identifier)
      if (swipe.scrolling()) e.preventDefault()
      if (!lines) return
      if (term.modes.mouseTrackingMode !== 'none') {
        term.element?.querySelector('.xterm-screen')?.dispatchEvent(new WheelEvent('wheel', { deltaY: lines, deltaMode: WheelEvent.DOM_DELTA_LINE, clientX: t0.clientX, clientY: t0.clientY, bubbles: true, cancelable: true }))
      } else term.scrollLines(lines)
    }
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length === 1) swipe.start(e.touches[0].clientY, e.touches[0].identifier)
      else swipe.end()
    }
    host.addEventListener('touchstart', onTouchStart, { passive: true })
    host.addEventListener('touchmove', onTouchMove, { passive: false })
    host.addEventListener('touchend', onTouchEnd, { passive: true })
    host.addEventListener('touchcancel', onTouchEnd, { passive: true })
    // Safari·iOS 한글: 조합 중인 글자를 붙들었다가 다음 입력에서 보낸다. 그 사이엔 xterm의 조합 표시 자리에 미리 보여 준다.
    const hangul = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Android/.test(navigator.userAgent)
      ? createHangulInput((t) => { touch(); term.input(t, true) }, (t) => {
        const view = term.element?.querySelector<HTMLElement>('.composition-view')
        const screen = term.element?.querySelector<HTMLElement>('.xterm-screen')
        if (!view || !screen) return
        const w = screen.clientWidth / term.cols
        const h = screen.clientHeight / term.rows
        const buf = term.buffer.active
        Object.assign(view.style, { left: `${Math.min(buf.cursorX, term.cols - 1) * w}px`, top: `${buf.cursorY * h}px`, height: `${h}px`, lineHeight: `${h}px`, fontFamily: term.options.fontFamily ?? '', fontSize: `${term.options.fontSize}px` })
        view.textContent = t
        view.classList.toggle('active', t !== '')
      })
      : undefined
    const onImeKey = (e: KeyboardEvent) => { if (hangul?.keydown(e.keyCode, e.key)) e.stopPropagation() }
    const onImeInput = (e: Event) => { const ie = e as InputEvent; if (hangul?.input(ie.inputType, ie.data)) e.stopPropagation() }
    const onImeKeyPress = (e: KeyboardEvent) => { if (hangul?.keypress(e.key)) e.stopPropagation() }
    const onCompStart = () => hangul?.composition(true)
    const onCompEnd = () => hangul?.composition(false)
    const onImeBlur = () => hangul?.flush()
    if (hangul) {
      host.addEventListener('keydown', onImeKey, true)
      host.addEventListener('keypress', onImeKeyPress, true)
      host.addEventListener('input', onImeInput, true)
      host.addEventListener('compositionstart', onCompStart, true)
      host.addEventListener('compositionend', onCompEnd, true)
      host.addEventListener('focusout', onImeBlur, true)
    }
    // Ctrl을 켠 채 친 글자는 제어 문자로 바꾼다. 한글 조합 중 글자는 xterm이 보류하고 확정 글자만 내므로 그대로 보낸다.
    const dataSub = term.onData((d) => {
      let data = d
      if (ctrlRef.current) { data = applyCtrl(d); ctrlRef.current = false; setCtrlOn(false) }
      queue.push(data, performance.now() - lastUserAt < CLAIM_WINDOW_MS)
    })
    let pasteTimer: ReturnType<typeof setTimeout> | undefined
    keyRef.current = {
      // 키 줄은 사람이 누른 것이므로 항상 주인 요청(claim)으로 보낸다.
      // Ctrl은 다음 키 하나에만 적용된다. 키 줄의 키도 그 하나로 치고, 조합 뜻이 없으면 원래 바이트를 보낸 채 꺼진다.
      key: (k) => {
        hangul?.flush()
        const data = specialKeyBytes(k, term.modes.applicationCursorKeysMode)
        const out = ctrlRef.current ? applyCtrl(data) : data
        if (ctrlRef.current) { ctrlRef.current = false; setCtrlOn(false) }
        queue.push(out, true)
      },
      ctrl: () => { ctrlRef.current = !ctrlRef.current; setCtrlOn(ctrlRef.current) },
      paste: () => {
        hangul?.flush()
        navigator.clipboard.readText().then((text) => { touch(); term.paste(text) }).catch(() => {
          setPasteDenied(true)
          clearTimeout(pasteTimer)
          pasteTimer = setTimeout(() => setPasteDenied(false), 5000)
        })
      },
      claimSize: () => {
        const d = fit.proposeDimensions()
        if (!d || !Number.isFinite(d.cols) || !Number.isFinite(d.rows)) return Promise.resolve()
        return api.terminalResizeAt(endpoint, clientId, Math.max(20, Math.min(500, d.cols)), Math.max(5, Math.min(200, d.rows)))
      },
    }

    // 터미널 안에서는 Tab·Esc·Ctrl 조합이 모두 프로그램으로 가므로 F6이 포커스를 밖(보기 전환)으로 보내는 탈출 키다.
    term.attachCustomKeyEventHandler((e) => {
      if (e.key !== 'F6') return true
      if (e.type === 'keydown') {
        e.preventDefault()
        const target = sessionId
          ? document.querySelector<HTMLElement>(`[data-view-switch="${sessionId}"] button`)
          : document.querySelector<HTMLElement>('[data-server-terminal-close]')
        target?.focus()
      }
      return false
    })

    // 크기: 내가 주인이면 창 크기에 맞추고 달라졌을 때 서버에 알린다. 다른 기기가 주인이면 그 크기를 따른다.
    let iAmOwner = false // 첫 스냅샷의 owner로 정한다. 그 전에 크기를 보내면 보기만 해도 주인이 바뀐다
    let lastSent = ''
    const applyFit = () => {
      if (!iAmOwner) return
      const d = fit.proposeDimensions()
      if (!d || !Number.isFinite(d.cols) || !Number.isFinite(d.rows)) return
      const cols = Math.max(20, Math.min(500, d.cols))
      const rows = Math.max(5, Math.min(200, d.rows))
      if (cols !== term.cols || rows !== term.rows) {
        const rowsChanged = rows !== term.rows
        term.resize(cols, rows)
        if (rowsChanged) term.scrollToBottom() // 키보드로 줄이 줄어도 입력 줄·커서가 아래에 가려지지 않게 한다
      }
      const key = `${cols}x${rows}`
      if (key !== lastSent) {
        lastSent = key
        void api.terminalResizeAt(endpoint, clientId, cols, rows).catch(() => { lastSent = '' })
      }
    }
    const follow = (m: { cols: number; rows: number; owner?: string }) => {
      iAmOwner = m.owner === undefined || m.owner === clientId
      setOtherOwner(!iAmOwner)
      if (m.cols !== term.cols || m.rows !== term.rows) term.resize(m.cols, m.rows)
      lastSent = iAmOwner ? `${m.cols}x${m.rows}` : ''
      applyFit()
    }
    let raf = 0
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(applyFit)
    })
    ro.observe(host)

    // 폰: 사용자가 터미널을 탭해 키보드가 열릴 때 이 기기가 크기 주인이 아니면 가져온다(안 그러면 입력 줄이 키보드 뒤에 남는다).
    // 데스크탑은 보기만 해도 주인이 바뀌지 않도록 폰에만 건다.
    const onHostFocusIn = () => { if (!iAmOwner) void keyRef.current?.claimSize().catch(() => {}) }
    // 키보드 높이가 바뀌면 줄 수를 다시 맞추고 입력 줄이 보이게 아래로 내린다.
    const vv = coarse ? window.visualViewport : null
    let kbRaf = 0
    const onViewportResize = () => {
      cancelAnimationFrame(kbRaf)
      kbRaf = requestAnimationFrame(() => {
        if (!host.contains(document.activeElement)) return
        applyFit()
        term.scrollToBottom()
      })
    }
    if (coarse) host.addEventListener('focusin', onHostFocusIn)
    vv?.addEventListener('resize', onViewportResize)

    // 출력 스트림. 공통 전송(토큰이 있으면 헤더 인증)으로 열고, 끊기거나 거절당하면 점점 길게 쉬며 다시 연다.
    // 서버는 새 연결마다 흐름 제어 몫을 0에서 시작하므로 연결이 열릴 때만 ack 상태를 비운다(옛 연결의 쓰기 완료는 flow가 거른다).
    const flow = createOutputFlow(acker)
    let closed = false
    let disposed = false // 해제된 뒤에도 xterm 쓰기 대기열은 콜백을 부르므로 그 안의 일은 건너뛴다
    let backoff = 600
    let cancelRetry: (() => void) | undefined
    let es: SseHandle | null = null
    const connect = () => {
      if (closed) return
      es = openSse({
        url: api.terminalStreamUrlAt(endpoint, clientId),
        sessionId: sessionId ?? 'server-terminal',
        onOpen: () => {
          backoff = 600
          flow.open()
        },
        onMessage: (data) => {
          const m = parseStreamMessage(data)
          if (!m) return
          setReconnecting(false)
          const g = flow.token()
          const acked = (n: number) => { if (!disposed) flow.written(g, n) }
          if (m.t === 'snapshot') {
            // 쓰기는 대기열을 거치므로 화면 지우기도 그 순서 안에서 한다. 아니면 앞선 출력의 꼬리가 지운 뒤에 그려진다.
            term.write('', () => {
              if (disposed) return
              term.reset()
              follow(m)
              term.write(m.data, () => acked(m.data.length))
            })
          } else if (m.t === 'out') {
            term.write(m.data, () => { acked(m.data.length); measure?.written() })
          } else if (m.t === 'size') {
            term.write('', () => { if (!disposed) follow(m) })
          } else {
            closed = true
            es?.close() // 종료는 presence 또는 onExit가 알린다
            onExitRef.current?.()
          }
        },
        onError: () => {
          es?.close()
          es = null
          if (closed) return
          setReconnecting(true)
          cancelRetry = reconnectAfterRefresh(backoff, () => {
            // 이 기기가 참여자가 아니면 재시도를 멈추고 직접 연결하게 한다.
            void api.terminalStreamDeniedAt(endpoint, clientId).then((denied) => {
              if (closed) return
              if (denied) { setReconnecting(false); setNeedJoin(true) } else connect()
            })
          }) // 액세스 쿠키 만료 대비로 갱신을 기다린 뒤 다시 연다
          backoff = Math.min(Math.round(backoff * 1.8), 10000)
        },
      })
    }
    connect()
    // 참여 요청(재확인 창은 req()가 띄운다)이 성공하면 스트림을 다시 연다.
    const join = () => {
      const { cols, rows } = term
      const doJoin = onJoinRef.current
        ? onJoinRef.current(clientId, cols, rows)
        : sessionId ? api.startTerminal(sessionId, clientId, cols, rows) : Promise.reject(new Error('no join handler'))
      // 스냅샷이 오기 전 빈 화면에는 다시 연결 중 표시를 둔다.
      return doJoin.then(() => { if (closed) return; setNeedJoin(false); setReconnecting(true); backoff = 600; connect() })
    }
    joinRef.current = join

    // 이 기기에서 스위치를 눌러 들어왔거나 포커스가 비어 있을 때만 가져온다. 다른 칸·다른 입력란을 쓰는 중이면 뺏지 않는다.
    const active = document.activeElement
    const idle = !active || active === document.body || active === document.documentElement
    const mine = sessionId ? !!active?.closest(`[data-view-switch="${sessionId}"]`) : true
    if (!coarse && (idle || mine)) term.focus() // 폰은 가상 키보드가 저절로 올라오지 않게 둔다

    return () => {
      closed = true
      disposed = true
      cancelRetry?.()
      es?.close()
      ro.disconnect()
      cancelAnimationFrame(raf)
      cancelAnimationFrame(kbRaf)
      host.removeEventListener('focusin', onHostFocusIn)
      vv?.removeEventListener('resize', onViewportResize)
      clearTimeout(droppedTimer)
      clearTimeout(pasteTimer)
      keyRef.current = null
      joinRef.current = null
      host.removeEventListener('keydown', onKeydown, true)
      host.removeEventListener('paste', touch, true)
      host.removeEventListener('compositionend', touch, true)
      host.removeEventListener('keydown', onImeKey, true)
      host.removeEventListener('keypress', onImeKeyPress, true)
      host.removeEventListener('input', onImeInput, true)
      host.removeEventListener('compositionstart', onCompStart, true)
      host.removeEventListener('compositionend', onCompEnd, true)
      host.removeEventListener('focusout', onImeBlur, true)
      host.removeEventListener('touchstart', onTouchStart)
      host.removeEventListener('touchmove', onTouchMove)
      host.removeEventListener('touchend', onTouchEnd)
      host.removeEventListener('touchcancel', onTouchEnd)
      linkDisp.dispose()
      dataSub.dispose()
      queue.reset()
      acker.reset()
      measure?.stop()
      term.dispose()
      termRef.current = null
    }
  }, [endpoint, sessionId, fixedClientId])

  // 밝음·어두움이 바뀌면 색을 다시 읽는다.
  useEffect(() => {
    const term = termRef.current
    if (term) term.options.theme = buildTerminalTheme(readVar, mode)
  }, [mode])

  const join = () => {
    if (joining) return
    setJoining(true)
    void joinRef.current?.()
      // 재확인 창을 취소한 것은 실패로 알리지 않는다.
      .catch((e) => { if ((e as { code?: string }).code !== 'reauth_required') actions.showError(errMsg(e)) })
      .finally(() => setJoining(false))
  }
  const claimSize = () => {
    if (claiming) return
    setClaiming(true)
    void keyRef.current?.claimSize()
      .catch((e) => actions.showError(errMsg(e)))
      .finally(() => setClaiming(false))
  }

  const narrow = s.isNarrow
  const pill = { padding: '4px 10px', borderRadius: R.full, fontSize: 12, fontWeight: 500 } as const
  return (
    <div
      data-terminal-pane=""
      role="region"
      aria-label={t('session.terminal.region')}
      aria-describedby={hintId}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      style={{
        margin: flush ? 0 : narrow ? '0 0 var(--safe-bottom, env(safe-area-inset-bottom))' : '0 8px 8px',
        padding: narrow ? '6px 8px' : '10px 12px',
        background: C.cell,
        border: flush ? 'none' : `0.5px solid ${C.sep}`,
        borderRadius: flush || narrow ? 0 : R.field,
        overflow: 'hidden',
      }}
    >
      <span id={hintId} className="sr-only">{t('session.terminal.leaveHint')}</span>
      {/* 다른 기기가 화면 크기 주인일 때는 좁은 화면에서 오른쪽이 잘릴 수 있으므로 가로 스크롤을 허용한다. */}
      <div className={otherOwner ? 'scroll-area' : undefined} style={{ flex: 1, minWidth: 0, minHeight: 0, overflowX: otherOwner ? 'auto' : 'hidden', overflowY: 'hidden' }}>
        <div ref={hostRef} style={{ width: '100%', height: '100%' }} />
      </div>
      {otherOwner && (
        <div className="flex items-center justify-end" style={{ flexShrink: 0, gap: 8, paddingTop: 4, fontSize: 12, color: C.label2 }}>
          {t('session.terminal.ownerOther')}
          <Button tone="gray" height={s.coarsePointer ? 44 : 28} paddingX={10} fontSize={12} busy={claiming} onClick={claimSize}>{t('session.terminal.ownerFit')}</Button>
        </div>
      )}
      {s.coarsePointer && (
        <TerminalKeys ctrlOn={ctrlOn} onKey={(k) => keyRef.current?.key(k)} onCtrl={() => keyRef.current?.ctrl()} onPaste={() => keyRef.current?.paste()} />
      )}
      {(reconnecting || needJoin || pasteDenied || dropped) && (
        <div
          className="flex flex-col items-center"
          style={{ position: 'absolute', top: 8, left: '50%', transform: 'translateX(-50%)', zIndex: 1, gap: 6, pointerEvents: 'none', maxWidth: 'calc(100% - 16px)' }}
        >
          {reconnecting && <div role="status" style={{ ...pill, background: C.fill, color: C.label2 }}>{t('session.terminal.reconnecting')}</div>}
          {needJoin && (
            <div className="flex items-center" style={{ ...pill, gap: 8, background: C.fill, color: C.label2, pointerEvents: 'auto' }}>
              <Button tone="gray" height={s.coarsePointer ? 44 : 28} paddingX={10} fontSize={12} busy={joining} onClick={join}>{t('session.terminal.join')}</Button>
            </div>
          )}
          {pasteDenied && <div role="status" style={{ ...pill, background: C.fill, color: C.label2 }}>{t('session.terminal.pasteDenied')}</div>}
          {dropped && (
            <div role="status" className="flex items-center" style={{ ...pill, gap: 6, background: C.attnSoft, color: C.attn }}>
              <CircleAlert size={13} aria-hidden />
              {t('session.terminal.inputDropped')}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
