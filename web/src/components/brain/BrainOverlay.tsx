// 프로젝트 패널(코드 이름 brain) —
//   데스크톱: 우측 고정 도킹 패널(BrainDockedPanel)
//   모바일 하단 '프로젝트' 탭: 프로젝트 목록(1층) → 프로젝트 상세(2층) 2단 구조(BrainMobileView)
//   모바일 대화방: 상단 버튼으로 여는 현재 세션 고정 시트(MobileProjectSheet)
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronLeft, GitBranch, X } from 'lucide-react'
import markUrl from '../../assets/aether-chamding-mark.png'
import { C, MS, R, Z } from '../../design/tokens'
import { useT } from '../../lib/i18n'
import { actions, useStore } from '../../lib/store'
import { useDismiss, useListKeys, useExitAnim } from '../../lib/hooks'
import { folderName } from '../../lib/sessionGroups'
import {
  resolveMobileProjectBack,
  worktreeChoices,
  type ProjectTarget,
  type ProjectWorktreeChoice,
} from '../../lib/projectTarget'
import { IconButton, ModalCard, ModalShell, PopoverSurface, SegmentedControl } from '../ui'
import { BRAIN_TABS } from './brainTabList'
import { BrainChrome } from './BrainChrome'
import { useBrainChrome } from './useBrainChrome'
import { HOME_HEAD_H } from '../shell/homeLayout'
import { useScrollCollapse } from '../shell/useScrollCollapse'
import { ProjectChangesView } from './ProjectChangesView'
import { ProjectFilesView } from './ProjectFilesView'
import { ProjectListView } from './ProjectListView'
import { ProjectNotesView } from './ProjectNotesView'
import { ProjectRunView } from './ProjectRunView'
import { defaultProjectTab } from '../../lib/projectNotes'
import { useProjectChanges } from './useProjectChanges'
import { toBrainTab } from '../../lib/brain'

/** 데스크톱 우측에 토글로 도킹되는 3번째 패널("목록 | 대화 | 프로젝트"). */
export function BrainDockedPanel() {
  const s = useStore()
  const { mounted, closing } = useExitAnim(!s.isNarrow && s.brainOpen, MS.out)
  // 열 때는 한 프레임 접힌 모습을 그린 뒤 펼쳐야 transition이 걸린다(Collapse와 같은 방식).
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (!mounted) return
    const f = requestAnimationFrame(() => setReady(true))
    return () => { cancelAnimationFrame(f); setReady(false) }
  }, [mounted])
  if (!mounted) return null
  return (
    <div className="brain-dock-shell" data-open={ready && !closing ? '1' : '0'} inert={closing}>
      <BrainChrome trackScroll>
        <BrainPanelContent mode="docked" />
      </BrainChrome>
    </div>
  )
}

/** 모바일 상위 화면의 '프로젝트' 탭 — 1층 프로젝트 목록 ↔ 2층 프로젝트 상세. */
export function BrainMobileView() {
  const s = useStore()
  const rootPath = s.mobileProjectPath
  if (!rootPath) {
    return <ProjectListView onPick={(p) => actions.openMobileProject(p)} />
  }
  return (
    <BrainChrome key={rootPath} trackScroll>
      <MobileProjectDetail rootPath={rootPath} />
    </BrainChrome>
  )
}

function MobileProjectDetail({ rootPath }: { rootPath: string }) {
  const s = useStore()
  const t = useT()
  const choices = useMemo(() => worktreeChoices(rootPath, s.rooms, s.sessions), [rootPath, s.rooms, s.sessions])
  const [choiceId, setChoiceId] = useState<string>('root')
  const picked = choices.find((c) => c.id === choiceId) ?? choices[0]!

  const target = useMemo<ProjectTarget>(
    () => ({
      kind: 'folder',
      folderPath: picked.folderPath,
      rootPath,
      execId: picked.execId,
      roomId: picked.roomId,
    }),
    [picked.folderPath, picked.execId, picked.roomId, rootPath],
  )

  return (
    <BrainPanelContent
      mode="mobile"
      target={target}
      fallbackName={folderName(rootPath)}
      listBack={{ label: t('project.list.title'), onBack: () => actions.closeMobileProject() }}
      worktrees={choices.length > 1 ? { choices, current: picked, onPick: setChoiceId } : undefined}
    />
  )
}

/** 모바일 대화방 헤더의 프로젝트 버튼으로 여는 현재 세션 고정 시트. */
export function MobileProjectSheet() {
  const s = useStore()
  const sheet = s.mobileProjectSheet
  const sess = sheet ? s.sessions.find((x) => x.id === sheet.execId) : undefined
  const target = useMemo<ProjectTarget | null>(
    () => (sheet ? { kind: 'session', execId: sheet.execId, roomId: sheet.roomId, folderPath: sess?.cwd } : null),
    [sheet, sess?.cwd],
  )
  if (!sheet || !target) return null

  return (
    <ModalShell onClose={actions.closeMobileProjectSheet} zIndex={Z.root.brain}>
      <ModalCard variant="sheet" split flush data-window="mobile-project-sheet" style={{ background: C.bg }}>
        <BrainChrome key={sheet.execId}>
          <BrainPanelContent
            mode="sheet"
            target={target}
            fallbackName={sess?.cwd ? folderName(sess.cwd) : undefined}
            isolated={sess?.isolated}
            onCloseSheet={actions.closeMobileProjectSheet}
          />
        </BrainChrome>
      </ModalCard>
    </ModalShell>
  )
}

/** 하위 호환: 데스크톱은 도킹 패널, 모바일은 상위 탭/시트에서 그리므로 모달 오버레이는 비워 둔다. */
export function BrainOverlay() {
  return null
}

type PanelMode = 'docked' | 'mobile' | 'sheet'

function BrainPanelContent({
  mode,
  target: overrideTarget,
  fallbackName,
  isolated,
  listBack,
  worktrees,
  onCloseSheet,
}: {
  mode: PanelMode
  target?: ProjectTarget | null
  fallbackName?: string
  isolated?: boolean
  listBack?: { label: string; onBack: () => void }
  worktrees?: {
    choices: ProjectWorktreeChoice[]
    current: ProjectWorktreeChoice
    onPick: (id: string) => void
  }
  onCloseSheet?: () => void
}) {
  const s = useStore()
  const t = useT()
  const { back: innerBack, scroller } = useBrainChrome()
  const docked = mode === 'docked'
  const isSheet = mode === 'sheet'
  const back = mode === 'mobile' ? resolveMobileProjectBack(innerBack, listBack ?? null) : innerBack
  const tab = toBrainTab(s.brainTab)
  const pc = useProjectChanges(overrideTarget)

  // 사용자가 탭을 직접 고른 대상. 그런 대상에서는 자동으로 탭을 바꾸지 않는다.
  const pickedFor = useRef<string | null>(null)
  // 자동 기본 탭은 대상마다 응답이 처음 도착했을 때 한 번만 맞춘다.
  const autoFor = useRef<string | null>(null)
  const targetKeyVal = pc.key
  const first = pc.data
  useEffect(() => {
    if (!targetKeyVal || !first || autoFor.current === targetKeyVal) return
    autoFor.current = targetKeyVal
    if (pickedFor.current === targetKeyVal) return
    const want = defaultProjectTab(first)
    actions.setBrainTab(want)
  }, [targetKeyVal, first])

  const showTabs = BRAIN_TABS.length > 1
  const scrollerRef = useRef<HTMLDivElement>(null)
  const asideRef = useRef<HTMLElement>(null)
  // 모바일 홈 탭에서 유리 헤더 전환. 2층 상세(listBack) 또는 3층 파일 보기(innerBack)에서는 꺼 둔다.
  useScrollCollapse(mode === 'mobile' && !back ? scroller : null, asideRef)
  const tabIndex = Math.max(0, BRAIN_TABS.findIndex((tb) => tb.id === tab))
  const [dir, setDir] = useState<'tab-in-r' | 'tab-in-l'>('tab-in-r')
  const [prevTab, setPrevTab] = useState(tabIndex)
  if (prevTab !== tabIndex) {
    setPrevTab(tabIndex)
    setDir(tabIndex >= prevTab ? 'tab-in-r' : 'tab-in-l')
  }

  useEffect(() => {
    scrollerRef.current?.scrollTo({ top: 0 })
  }, [tab])

  /** 파일 멘션 · 할 일 · 명령 오류를 채팅 입력창으로 보낸다. */
  const onSendToChat = useCallback(
    (text: string, noticeTitle?: string, noticeMsg?: string) => {
      if (pc.roomId) {
        actions.editMessage(text, pc.roomId, { append: true })
        if (noticeTitle) actions.showNotice({ title: noticeTitle, message: noticeMsg })
        if (isSheet) {
          onCloseSheet?.()
        } else if (mode === 'mobile') {
          actions.selectSession(pc.roomId)
        }
        return
      }
      // 세션이 없는 폴더면 이 폴더가 선택된 새 세션 창을 열어 자연스럽게 이어 준다.
      const cwd = pc.target?.kind === 'folder' ? pc.target.folderPath : pc.target?.folderPath
      actions.openModal(cwd ? { cwd } : undefined)
      actions.showNotice({ title: t('project.list.noSessionForChat') })
    },
    [pc.roomId, pc.target, isSheet, mode, onCloseSheet, t],
  )

  const tabItems = BRAIN_TABS.map((tb) => ({ value: tb.id, label: t(tb.labelKey) }))
  const titleText = pc.data?.projectName || fallbackName || t('brain.header.title')
  const showBackOnly = !!innerBack
  const showHeaderRow = docked || isSheet || !!back || !!titleText

  return (
    <aside
      ref={asideRef}
      data-brain=""
      data-brain-docked={docked ? '1' : '0'}
      data-brain-mode={mode}
      // 모바일 2층 상세·3층 파일 보기에서는 홈 탭 스와이프를 멈추고 홈 머리를 비켜 준다.
      data-review-detail-open={mode === 'mobile' && back ? '1' : undefined}
      aria-label={t('brain.header.title')}
      className={docked ? 'side-anim flex min-h-0 flex-col' : 'flex min-h-0 flex-1 flex-col'}
      style={
        docked
          ? {
              width: '100%',
              height: '100%',
              margin: 0,
              paddingRight: 'env(safe-area-inset-right)',
              flexShrink: 0,
              borderRadius: 0,
              background: C.cell,
              border: 'none',
              overflow: 'hidden',
            }
          : {
              background: C.bg,
              overflow: 'hidden',
            }
      }
    >
      <header
        className={docked || isSheet ? 'flex flex-col' : 'brain-head-glass flex flex-col'}
        style={{
          flexShrink: 0,
          gap: 10,
          padding: docked
            ? '12px 14px 10px'
            : isSheet
              ? '18px 14px 10px'
              : back
                ? 'env(safe-area-inset-top) 14px 10px 6px'
                : `${HOME_HEAD_H} 16px 10px`,
          background: docked ? C.cell : C.bg,
          borderBottom: docked || isSheet ? `0.5px solid ${C.sep}` : undefined,
        }}
      >
        {showHeaderRow && (
          <div className="flex items-center" style={{ gap: 8, minWidth: 0, ...(mode === 'mobile' && back && { minHeight: 48 }) }}>
            {back && (
              <button
                type="button"
                data-project-back=""
                className="press hit-44 inline-flex items-center"
                onClick={back.onBack}
                style={{
                  gap: 2,
                  height: docked ? 32 : 44,
                  padding: 0,
                  border: 'none',
                  background: 'transparent',
                  color: C.tint,
                  fontSize: docked ? 15 : 16,
                  fontWeight: 600,
                  cursor: 'pointer',
                  flex: showBackOnly ? 1 : undefined,
                  flexShrink: 0,
                  minWidth: 0,
                }}
              >
                <ChevronLeft size={docked ? 18 : 24} />
                <span className="truncate">{back.label}</span>
              </button>
            )}

            {!showBackOnly && (
              <div className="flex min-w-0 flex-1 items-center" style={{ gap: 8 }}>
                {docked && <img src={markUrl} alt="" width={24} height={24} style={{ display: 'block', flexShrink: 0, borderRadius: 6 }} />}
                <div className={docked ? 'min-w-0 flex-1' : 'flex min-w-0 flex-1 items-center'} style={{ gap: 6 }}>
                  <div className="truncate" style={{ fontWeight: 700, color: C.label, fontSize: 15.5, letterSpacing: '-0.015em', lineHeight: 1.25 }}>
                    {titleText}
                  </div>
                  {pc.data?.isGit && pc.data.branch && (
                    <span
                      className="inline-flex items-center font-mono"
                      aria-label={t('project.branchLabel', { name: pc.data.branch })}
                      style={{ maxWidth: '45%', gap: 4, marginTop: docked ? 2 : 0, padding: '1px 7px', borderRadius: R.xs, background: C.cell2, border: `1px solid ${C.sepSoft}`, color: C.label2, fontSize: 11.5, fontWeight: 500, flexShrink: 0 }}
                    >
                      <GitBranch size={12} aria-hidden style={{ flexShrink: 0 }} />
                      <span className="truncate">{pc.data.branch}</span>
                    </span>
                  )}
                  {isolated && (
                    <span style={{ flexShrink: 0, fontSize: 11.5, fontWeight: 600, padding: '1px 7px', borderRadius: R.full, background: C.fill, color: C.label2 }}>
                      {t('nav.session.isolated')}
                    </span>
                  )}
                </div>
              </div>
            )}

            {!showBackOnly && worktrees && (
              <WorktreeSwitcher
                choices={worktrees.choices}
                current={worktrees.current}
                onPick={worktrees.onPick}
              />
            )}

            {(docked || isSheet) && (
              <IconButton
                type="button"
                label={t('common.close')}
                size={isSheet ? 34 : 30}
                color={C.label2}
                lift={false}
                className="press icon-ghost hit-44"
                onClick={() => (isSheet ? onCloseSheet?.() : actions.closeBrain())}
              >
                <X size={isSheet ? 18 : 16} />
              </IconButton>
            )}
          </div>
        )}

        {showTabs && !showBackOnly && (
          <SegmentedControl
            items={tabItems}
            value={tab}
            onChange={(v) => { pickedFor.current = pc.key; actions.setBrainTab(v as typeof tab) }}
            itemHeight={docked ? 30 : 34}
            fullWidth
          />
        )}
      </header>

      <div
        ref={scrollerRef}
        className="scroll-area"
        style={{
          flex: 1,
          minHeight: 0,
          overflow: 'hidden',
          padding: docked ? '12px 14px 14px' : isSheet ? '12px 14px 12px' : '12px 16px 0',
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
        }}
      >
        <div className="scroll-glass-fade" aria-hidden />
        <div key={tab} className={dir} style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {tab === 'changes' ? <ProjectChangesView key={pc.key} pc={pc} docked={docked || isSheet} onSendToChat={onSendToChat} />
            : tab === 'files' ? <ProjectFilesView key={pc.key} pc={pc} docked={docked || isSheet} onSendToChat={onSendToChat} />
            : tab === 'notes' ? <ProjectNotesView key={pc.key} pc={pc} docked={docked || isSheet} onSendToChat={onSendToChat} />
            : <ProjectRunView key={pc.key} pc={pc} docked={docked || isSheet} onSendToChat={onSendToChat} />}
        </div>
      </div>
    </aside>
  )
}

/** 원본 폴더 ↔ 격리 작업 복사본 전환 칩. 복사본 세션이 1개 이상일 때만 표시된다. */
function WorktreeSwitcher({
  choices,
  current,
  onPick,
}: {
  choices: ProjectWorktreeChoice[]
  current: ProjectWorktreeChoice
  onPick: (id: string) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const { wrapRef, triggerRef, close, onKeyDown } = useListKeys(open, setOpen)
  useDismiss(wrapRef, () => setOpen(false), open)

  const labelOf = (c: ProjectWorktreeChoice) =>
    c.isRoot ? t('project.worktree.root') : t('project.worktree.copy', { name: c.label || t('nav.session.untitled') })

  return (
    <div ref={wrapRef} onKeyDown={onKeyDown} className="relative" style={{ flexShrink: 0 }}>
      <button
        ref={triggerRef}
        type="button"
        data-worktree-switcher=""
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('project.worktree.label')}
        onClick={() => setOpen((v) => !v)}
        className="press hit-44 inline-flex items-center"
        style={{
          gap: 4,
          height: 30,
          maxWidth: 140,
          padding: '0 9px',
          border: 'none',
          borderRadius: R.full,
          background: current.isRoot ? C.fill : C.tintSoft,
          color: current.isRoot ? C.label2 : C.tint,
          fontSize: 12,
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        <span className="truncate">{current.isRoot ? t('project.worktree.root') : (current.label || t('nav.session.isolated'))}</span>
        <ChevronDown size={13} aria-hidden style={{ flexShrink: 0 }} />
      </button>

      {open && (
        <PopoverSurface role="listbox" direction="down" align="right" minWidth={210}>
          <div className="flex flex-col" style={{ padding: 6 }}>
            {choices.map((c) => {
              const active = c.id === current.id
              return (
                <button
                  key={c.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => { close(); onPick(c.id) }}
                  className="press-row flex items-center text-left"
                  style={{
                    gap: 8,
                    minHeight: 40,
                    padding: '6px 10px',
                    border: 'none',
                    borderRadius: R.sm,
                    background: active ? C.tintSoft : 'transparent',
                    color: active ? C.tint : C.label,
                    fontSize: 13.5,
                    fontWeight: active ? 600 : 500,
                    cursor: 'pointer',
                  }}
                >
                  <span className="truncate" style={{ flex: 1, minWidth: 0 }}>{labelOf(c)}</span>
                  {active && <Check size={15} aria-hidden style={{ flexShrink: 0 }} />}
                </button>
              )
            })}
          </div>
        </PopoverSurface>
      )}
    </div>
  )
}
