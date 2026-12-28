// 새 세션으로 넘기기 창. 세 가지 모습이다.
//   form    다음에 할 일(선택)과 받는 곳을 정하고 [넘기기]를 누른다. 글이 없으면 AI가 대화를 보고 정하고, 결정할 것이 있으면 대화에서 먼저 묻는다.
//   waiting 이미 한도에 막혀 있어 풀릴 때까지 기다린다는 안내와 [확인]
//   result  복사만 고른 결과, 또는 새 세션을 만들지 못했을 때 남은 인계서 글(읽기 전용 + [복사])
// 서버가 인계서 쓰기부터 새 세션 만들기까지 끝까지 진행한다. 이 창은 시작을 알리고 결과를 보여 주기만 한다.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, ChevronRight } from 'lucide-react'
import { actions, useStore } from '../lib/store'
import { roomIdForExecution } from '../lib/workspaceRooms'
import { api } from '../lib/api'
import { errMsg } from '../lib/errors'
import { useT } from '../lib/i18n'
import { HANDOFF_FOCUS_MAX } from '../lib/handoff'
import { recentFolders } from '../lib/sessionGroups'
import type { HandoffInfo, ProviderAvailabilityResponse } from '../lib/types'
import { C, FONT, Z } from '../design/tokens'
import { Button, ModalCard, ModalFooter, ModalHeader, ModalShell, SegmentedControl, Switch } from './ui'
import { GroupTitle } from './settings/parts'
import { FolderChoices } from './folderPicker/FolderChoices'
import { useFolderBrowser } from './folderPicker/useFolderBrowser'
import { fieldStyle } from './newSession/fieldStyle'

const RECENT_FOLDERS = 4

export function HandoffSheet() {
  const sheet = useStore().handoffSheet
  if (!sheet) return null
  if (sheet.mode === 'result') return <ResultWindow sessionId={sheet.sessionId} />
  if (sheet.mode === 'review') return <ReviewWindow sessionId={sheet.sessionId} />
  if (sheet.mode === 'waiting') return <WaitingWindow sessionId={sheet.sessionId} />
  return <FormWindow sessionId={sheet.sessionId} />
}

type AnchorRect = { left: number; width: number }

/**
 * 컴퓨터에서는 넘기는 세션의 칸과 같은 가로 자리에 작은 창으로 띄운다. 칸을 못 찾거나 폰이면 null이라
 * 창 틀이 정한 자리(가운데 창 / 아래 시트)를 그대로 쓴다. 창 크기가 바뀌어도 칸을 따라가도록 그릴 때마다 잰다.
 */
function useAnchor(execId: string): AnchorRect | null {
  const st = useStore()
  if (st.isNarrow || typeof document === 'undefined') return null
  const el = document.querySelector(`[data-split-session="${roomIdForExecution(st.rooms, execId)}"]`)
  const r = el?.getBoundingClientRect()
  return r && r.width > 0 && r.height > 0 ? { left: r.left, width: r.width } : null
}

/**
 * 칸과 같은 폭, 화면 높이의 투명 틀 안에서 창을 가운데에 둔다. 틀은 눌림을 통과시켜 막 클릭(닫기)이 그대로 동작한다.
 * 세로를 칸에 맞추지 않는다. 4분할의 칸은 창보다 낮아서 화면 위아래로 넘쳐 잘린다.
 */
function Anchor({ rect, children }: { rect: AnchorRect | null; children: ReactNode }) {
  if (!rect) return <>{children}</>
  return (
    <div
      style={{ position: 'fixed', left: rect.left, top: 0, width: rect.width, height: '100%', boxSizing: 'border-box', padding: 20, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}
    >
      {children}
    </div>
  )
}

const CARD_CLICKABLE = { pointerEvents: 'auto' } as const

function FormWindow({ sessionId }: { sessionId: string }) {
  const s = useStore()
  const rect = useAnchor(sessionId)
  // 목록은 실시간 갱신으로 바로 맞지 않는 칸(복사본 변경 여부 등)이 있다. 열 때 한 번 맞춘다.
  useEffect(() => {
    void actions.refreshSessions()
  }, [])
  const t = useT()
  const narrow = s.isNarrow
  const item = s.sessions.find((x) => x.id === sessionId)
  const errorId = useId()
  const [focus, setFocus] = useState('')
  const [recipientOpen, setRecipientOpen] = useState(false)
  const [copyOnly, setCopyOnly] = useState(false)
  const [pickedProvider, setPickedProvider] = useState<string | null>(null)
  const [waitLimit, setWaitLimit] = useState(false)
  const [availability, setAvailability] = useState<ProviderAvailabilityResponse['availability'] | null>(null)
  const [folder, setFolder] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [decisions, setDecisions] = useState(0)
  // 안내 한 줄이다. 못 읽어도 넘기기는 그대로 되고, 서버가 결정을 직접 모아 넣는다.
  useEffect(() => {
    let alive = true
    api.sessionDecisions(sessionId).then((r) => alive && setDecisions(r.decisions.length)).catch(() => undefined)
    return () => {
      alive = false
    }
  }, [sessionId])

  // 복사본에서 일하던 세션은 원 폴더에서 이어 간다(복사본은 이 세션과 함께 사라진다).
  const defaultFolder = item?.workspaceSource || item?.cwd || ''
  const otherProviders = (s.providers ?? []).filter((p) => p.id !== item?.provider)
  // 한도에 막힌 세션은 기다리지 않고 기록으로 다른 AI에 넘기는 것이 기본이다. 기다리기는 이 AI가 직접 쓰는 길이라 받는 AI를 고르지 않는다.
  const limited = item?.attentionKind === 'rate_limit'
  const waiting = limited && waitLimit
  useEffect(() => {
    if (!limited) return
    let alive = true
    api.providerAvailability().then((r) => alive && setAvailability(r.availability)).catch(() => undefined)
    return () => {
      alive = false
    }
  }, [limited])
  const suggested = limited ? otherProviders.find((p) => !availability || availability[p.id]?.available !== false)?.id : undefined
  const providerId = waiting ? '' : pickedProvider ?? suggested ?? ''
  const toCopy = copyOnly && !waiting
  const sameLabel = t('handoff.to.same')
  const toSummary = toCopy
    ? t('handoff.to.copyOnly')
    : providerId || (folder && folder !== defaultFolder)
      ? [providerId ? otherProviders.find((p) => p.id === providerId)?.displayName : t('handoff.to.sameAi'), folder && folder !== defaultFolder ? folder : t('handoff.to.originalFolder')]
          .filter(Boolean)
          .join(' · ')
      : sameLabel
  const dirty = !!item?.isolated && !!item.needsApply

  async function submit() {
    if (busy) return
    setBusy(true)
    setError('')
    const r = await actions.startHandoff(sessionId, {
      ...(focus.trim() ? { focus: focus.trim() } : {}),
      ...(toCopy ? { copyOnly: true } : {}),
      ...(!toCopy && providerId ? { provider: providerId } : {}),
      ...(!toCopy && folder && folder !== defaultFolder ? { cwd: folder } : {}),
      ...(limited && !waiting ? { immediate: true } : {}),
    })
    setBusy(false)
    if (!r.ok) setError(r.error)
  }

  // 요청을 보내는 동안에는 닫지 않는다(Esc·바깥 누름·X·취소).
  const close = () => {
    if (!busy) actions.closeHandoff()
  }

  const submitBtn = (
    <Button
      key="submit"
      tone="primary"
      height={narrow ? 50 : 40}
      paddingX={18}
      fontSize={15}
      fullWidth={narrow}
      busy={busy}
      aria-describedby={error ? errorId : undefined}
      data-session-opt="handoff-submit"
      onClick={() => void submit()}
    >
      {t('handoff.submit')}
    </Button>
  )
  const cancelBtn = (
    <Button key="cancel" tone="gray" height={narrow ? 50 : 40} paddingX={18} fontSize={15} fullWidth={narrow} disabled={busy} onClick={close}>
      {t('handoff.cancel')}
    </Button>
  )

  return (
    <ModalShell onClose={close} zIndex={Z.root.handoff}>
      <Anchor rect={rect}>
      <ModalCard variant="sheet" maxWidth={480} style={CARD_CLICKABLE} data-window="handoff" data-modal="handoff">
        <ModalHeader title={t('handoff.title')} onClose={close} closeLabel={t('common.close')} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 22, minWidth: 0 }}>
          {limited && (
            <section>
              <GroupTitle>{t('handoff.limit.label')}</GroupTitle>
              <SegmentedControl
                items={[{ value: 'now', label: t('handoff.limit.now') }, { value: 'wait', label: t('handoff.limit.wait') }]}
                value={waitLimit ? 'wait' : 'now'}
                onChange={(v) => setWaitLimit(v === 'wait')}
                fullWidth
                fontSize={13.5}
                itemHeight={narrow ? 44 : 32}
              />
              <p role="status" style={{ margin: '8px 0 0', padding: '0 16px', fontSize: 13, color: C.label2, lineHeight: 1.45 }}>
                {t(waiting ? 'handoff.limit.waitNote' : toCopy ? 'handoff.limit.copyNote' : 'handoff.limit.nowNote')}
              </p>
            </section>
          )}
          <section>
            <GroupTitle>{t('handoff.focus.label')}</GroupTitle>
            <textarea
              className="sheet-field"
              aria-label={t('handoff.focus.label')}
              value={focus}
              maxLength={HANDOFF_FOCUS_MAX}
              rows={3}
              disabled={busy}
              placeholder={t(limited && !waiting ? 'handoff.focus.placeholderRecord' : 'handoff.focus.placeholder')}
              onChange={(e) => setFocus(e.target.value)}
              style={{ ...fieldStyle(), minHeight: 88, padding: '12px 16px', resize: 'vertical', lineHeight: 1.45 }}
            />
            {decisions > 0 && (
              <p role="status" style={{ margin: '8px 0 0', padding: '0 16px', fontSize: 13, color: C.label2, lineHeight: 1.45 }}>{t('handoff.decisions', { n: decisions })}</p>
            )}
          </section>

          <section>
            <GroupTitle>{t('handoff.to.label')}</GroupTitle>
            <button
              type="button"
              className="press"
              aria-expanded={recipientOpen}
              data-session-opt="handoff-recipient"
              onClick={() => setRecipientOpen((v) => !v)}
              style={{ ...fieldStyle(), display: 'flex', alignItems: 'center', gap: 8, minHeight: narrow ? 50 : 44, padding: '0 16px', textAlign: 'left', cursor: 'pointer' }}
            >
              <span className="truncate" style={{ flex: 1, minWidth: 0 }}>{toSummary}</span>
              <ChevronRight size={17} aria-hidden className="chev-rot" data-open={recipientOpen ? '1' : undefined} style={{ flexShrink: 0, color: C.label3 }} />
            </button>
            {recipientOpen && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16, marginTop: 12 }}>
                {!waiting && <div>
                  <div className="flex items-center" style={{ gap: 12, padding: '0 16px', minHeight: narrow ? 44 : 32 }}>
                    <span style={{ flex: 1, minWidth: 0, fontSize: 15, color: C.label }}>{t('handoff.to.copyOnly')}</span>
                    <Switch on={copyOnly} onChange={setCopyOnly} label={t('handoff.to.copyOnly')} disabled={busy} data-session-opt="handoff-copy-only" />
                  </div>
                  <p style={{ fontSize: 13, color: C.label2, lineHeight: 1.45, margin: '4px 0 0', padding: '0 16px' }}>{t('handoff.to.copyOnlyNote')}</p>
                </div>}
                {!toCopy && !waiting && otherProviders.length > 0 && (
                  <div>
                    <GroupTitle>{t('handoff.to.ai')}</GroupTitle>
                    <SegmentedControl
                      items={[{ value: '', label: t('handoff.to.sameAi') }, ...otherProviders.map((p) => ({ value: p.id, label: p.displayName }))]}
                      value={providerId}
                      onChange={setPickedProvider}
                      fullWidth
                      scrollable
                      fontSize={13.5}
                      itemHeight={narrow ? 36 : 32}
                    />
                  </div>
                )}
                {!toCopy && <RecipientFolders defaultFolder={defaultFolder} picked={folder ?? defaultFolder} onPick={setFolder} disabled={busy} />}
              </div>
            )}
            {dirty && (
              <div role="note" className="flex items-start" style={{ gap: 6, marginTop: 10, padding: '0 16px', fontSize: 13, lineHeight: 1.45, color: C.attn }}>
                <AlertTriangle size={14} aria-hidden style={{ flexShrink: 0, marginTop: 2 }} />
                <span>{t('handoff.copyDirty')}</span>
              </div>
            )}
          </section>
        </div>
        <ModalFooter>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%', alignItems: 'stretch' }}>
            {error && (
              <p id={errorId} role="alert" style={{ margin: 0, padding: '0 4px', fontSize: 13, lineHeight: 1.45, color: C.del, textAlign: 'left' }}>
                {t('handoff.error', { error })}
              </p>
            )}
            <div style={{ display: 'flex', flexDirection: narrow ? 'column' : 'row', justifyContent: 'flex-end', gap: 8 }}>
              {narrow ? [submitBtn, cancelBtn] : [cancelBtn, submitBtn]}
            </div>
          </div>
        </ModalFooter>
      </ModalCard>
      </Anchor>
    </ModalShell>
  )
}

/** 받을 폴더 고르기 — 이 세션의 폴더와 최근 폴더. 열렸을 때만 서버 위치 정보를 받는다. */
function RecipientFolders({ defaultFolder, picked, onPick, disabled }: { defaultFolder: string; picked: string; onPick: (path: string) => void; disabled: boolean }) {
  const t = useT()
  const s = useStore()
  const browser = useFolderBrowser()
  const rows = [defaultFolder, ...recentFolders(s.sessions, RECENT_FOLDERS)].filter((p, i, a) => p && a.indexOf(p) === i).slice(0, RECENT_FOLDERS + 1)
  return (
    <div>
      <GroupTitle>{t('handoff.to.folder')}</GroupTitle>
      <FolderChoices
        home={browser.places?.home ?? ''}
        rows={rows}
        picked={picked}
        ready
        failed={false}
        disabled={disabled}
        onPick={onPick}
        onRetry={() => void browser.loadPlaces()}
      />
    </div>
  )
}

/** 다른 AI에게 검토 맡기기. 검토할 AI를 고르면 같은 폴더에 새 세션이 열리고 검토 요청 글이 입력창에 들어간다. */
function ReviewWindow({ sessionId }: { sessionId: string }) {
  const s = useStore()
  const t = useT()
  const rect = useAnchor(sessionId)
  const narrow = s.isNarrow
  const errorId = useId()
  const item = s.sessions.find((x) => x.id === sessionId)
  const [availability, setAvailability] = useState<ProviderAvailabilityResponse['availability'] | null>(null)
  const [picked, setPicked] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // 쓸 수 있는 AI만 보인다. 받지 못하면 전부 보이고 서버가 만들 때 다시 확인한다.
  useEffect(() => {
    let alive = true
    api.providerAvailability().then((r) => alive && setAvailability(r.availability)).catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])
  const usable = (s.providers ?? []).filter((p) => !availability || availability[p.id]?.available !== false)
  // 원래 세션과 다른 AI를 앞에 둔다. 같은 AI도 고를 수 있다.
  const choices = [...usable.filter((p) => p.id !== item?.provider), ...usable.filter((p) => p.id === item?.provider)]
  const chosen = choices.some((p) => p.id === picked) ? picked : choices[0]?.id ?? ''

  async function submit() {
    if (busy || !chosen) return
    setBusy(true)
    setError('')
    const r = await actions.requestReview(sessionId, chosen)
    setBusy(false)
    if (!r.ok) setError(r.error)
  }

  // 요청을 보내는 동안에는 닫지 않는다(Esc·바깥 누름·X·취소).
  const close = () => {
    if (!busy) actions.closeHandoff()
  }

  const submitBtn = (
    <Button key="submit" tone="primary" height={narrow ? 50 : 40} paddingX={18} fontSize={15} fullWidth={narrow} busy={busy} disabled={!chosen} aria-describedby={error ? errorId : undefined} data-session-opt="review-submit" onClick={() => void submit()}>
      {t('handoff.review.submit')}
    </Button>
  )
  const cancelBtn = (
    <Button key="cancel" tone="gray" height={narrow ? 50 : 40} paddingX={18} fontSize={15} fullWidth={narrow} disabled={busy} onClick={close}>
      {t('handoff.cancel')}
    </Button>
  )
  return (
    <ModalShell onClose={close} zIndex={Z.root.handoff}>
      <Anchor rect={rect}>
        <ModalCard variant="sheet" maxWidth={480} style={CARD_CLICKABLE} data-window="handoff" data-modal="review-request">
          <ModalHeader title={t('handoff.review.title')} onClose={close} closeLabel={t('common.close')} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
            <section>
              <GroupTitle>{t('handoff.review.ai')}</GroupTitle>
              <SegmentedControl
                items={choices.map((p) => ({ value: p.id, label: p.id === item?.provider ? `${p.displayName} (${t('handoff.review.current')})` : p.displayName, disabled: busy }))}
                value={chosen}
                onChange={setPicked}
                fullWidth
                scrollable
                fontSize={13.5}
                itemHeight={narrow ? 36 : 32}
              />
            </section>
            <p style={{ margin: 0, fontSize: 13, color: C.label2, lineHeight: 1.45 }}>{t('handoff.review.note')}</p>
          </div>
          <ModalFooter>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%', alignItems: 'stretch' }}>
              {error && (
                <p id={errorId} role="alert" style={{ margin: 0, padding: '0 4px', fontSize: 13, lineHeight: 1.45, color: C.del, textAlign: 'left' }}>
                  {t('handoff.review.error', { error })}
                </p>
              )}
              <div style={{ display: 'flex', flexDirection: narrow ? 'column' : 'row', justifyContent: 'flex-end', gap: 8 }}>
                {narrow ? [submitBtn, cancelBtn] : [cancelBtn, submitBtn]}
              </div>
            </div>
          </ModalFooter>
        </ModalCard>
      </Anchor>
    </ModalShell>
  )
}

function WaitingWindow({ sessionId }: { sessionId: string }) {
  const rect = useAnchor(sessionId)
  const t = useT()
  const narrow = useStore().isNarrow
  const okRef = useRef<HTMLButtonElement>(null)
  return (
    <ModalShell onClose={actions.closeHandoff} zIndex={Z.root.handoff} initialFocusRef={okRef}>
      <Anchor rect={rect}>
      <ModalCard variant="sheet" maxWidth={420} style={CARD_CLICKABLE} data-window="handoff" data-modal="handoff-waiting">
        <ModalHeader title={t('handoff.waiting.title')} onClose={actions.closeHandoff} closeLabel={t('common.close')} />
        <p role="status" style={{ margin: 0, fontSize: 15, lineHeight: 1.5, color: C.label }}>{t('handoff.waiting.body')}</p>
        <ModalFooter>
          <Button ref={okRef} tone="primary" height={narrow ? 50 : 40} paddingX={18} fontSize={15} fullWidth={narrow} onClick={actions.closeHandoff}>
            {t('handoff.waiting.ok')}
          </Button>
        </ModalFooter>
      </ModalCard>
      </Anchor>
    </ModalShell>
  )
}

function ResultWindow({ sessionId }: { sessionId: string }) {
  const rect = useAnchor(sessionId)
  const t = useT()
  const narrow = useStore().isNarrow
  const [info, setInfo] = useState<HandoffInfo | null>(null)
  const [loadError, setLoadError] = useState('')
  const [copied, setCopied] = useState<'idle' | 'ok' | 'failed'>('idle')
  const boxRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    let alive = true
    api.getHandoff(sessionId)
      .then((r) => alive && setInfo(r))
      .catch((e: unknown) => alive && setLoadError(errMsg(e)))
    return () => {
      alive = false
    }
  }, [sessionId])
  useEffect(() => {
    if (copied === 'idle') return
    const id = window.setTimeout(() => setCopied('idle'), 2000)
    return () => window.clearTimeout(id)
  }, [copied])

  const result = info?.result
  async function copy() {
    if (!result) return
    try {
      await navigator.clipboard.writeText(result.text)
      setCopied('ok')
    } catch {
      boxRef.current?.select() // 클립보드를 못 쓰면 글을 골라 두어 직접 복사하게 한다
      setCopied('failed')
    }
  }
  // 결과를 다 읽었다. 서버에 남은 글을 지우고 닫는다. 지우기에 실패해도 창은 닫는다(다음에 새로 넘기면 덮어쓴다).
  function finish() {
    void api.clearHandoff(sessionId).catch(() => undefined)
    actions.closeHandoff()
  }

  return (
    <ModalShell onClose={actions.closeHandoff} zIndex={Z.root.handoff}>
      <Anchor rect={rect}>
      <ModalCard variant="sheet" maxWidth={560} style={CARD_CLICKABLE} data-window="handoff" data-modal="handoff-result">
        <ModalHeader title={t('handoff.result.title')} onClose={actions.closeHandoff} closeLabel={t('common.close')} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
          {loadError && <p role="alert" style={{ margin: 0, fontSize: 13, color: C.del }}>{t('handoff.result.failed', { error: loadError })}</p>}
          {!info && !loadError && <p role="status" style={{ margin: 0, fontSize: 13, color: C.label2 }}>{t('handoff.result.loading')}</p>}
          {result?.error && <p role="alert" style={{ margin: 0, fontSize: 13, lineHeight: 1.45, color: C.del }}>{result.error}</p>}
          {result?.source === 'skeleton' && <p style={{ margin: 0, fontSize: 13, lineHeight: 1.45, color: C.label2 }}>{t('handoff.result.skeleton')}</p>}
          {result && (
            <textarea
              ref={boxRef}
              readOnly
              className="sheet-field"
              aria-label={t('handoff.result.label')}
              value={result.text}
              rows={12}
              style={{ ...fieldStyle(), padding: '12px 16px', resize: 'vertical', lineHeight: 1.45, fontFamily: FONT.mono, fontSize: 13 }}
            />
          )}
          <p role="status" aria-live="polite" style={{ margin: 0, minHeight: 18, fontSize: 13, color: copied === 'failed' ? C.del : C.label2 }}>
            {copied === 'ok' ? t('handoff.result.copied') : copied === 'failed' ? t('handoff.result.copyFailed') : ''}
          </p>
        </div>
        <ModalFooter>
          <div style={{ display: 'flex', flexDirection: narrow ? 'column' : 'row', justifyContent: 'flex-end', gap: 8, width: '100%' }}>
            {(() => {
              const copyBtn = (
                <Button key="copy" tone="primary" height={narrow ? 50 : 40} paddingX={18} fontSize={15} fullWidth={narrow} disabled={!result} onClick={() => void copy()}>
                  {t('handoff.result.copy')}
                </Button>
              )
              const closeBtn = (
                <Button key="close" tone="gray" height={narrow ? 50 : 40} paddingX={18} fontSize={15} fullWidth={narrow} onClick={finish}>
                  {t('handoff.result.close')}
                </Button>
              )
              return narrow ? [copyBtn, closeBtn] : [closeBtn, copyBtn]
            })()}
          </div>
        </ModalFooter>
      </ModalCard>
      </Anchor>
    </ModalShell>
  )
}
