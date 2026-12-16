// 프로젝트 패널(코드 이름 brain) — 데스크톱은 우측 고정 도킹 패널, 모바일은 상위 탭 화면으로 그린다.
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, Columns2, GitBranch, X } from 'lucide-react'
import markUrl from '../../assets/aether-chamding-mark.png'
import { C, MS, R } from '../../design/tokens'
import { useT } from '../../lib/i18n'
import { actions, useStore } from '../../lib/store'
import { useExitAnim } from '../../lib/hooks'
import { IconButton, SegmentedControl } from '../ui'
import { BRAIN_TABS } from './brainTabList'
import { BrainChrome } from './BrainChrome'
import { useBrainChrome } from './useBrainChrome'
import { useScrollCollapse } from '../shell/useScrollCollapse'
import { ProjectChangesView } from './ProjectChangesView'
import { ProjectFilesView } from './ProjectFilesView'
import { ProjectNotesView } from './ProjectNotesView'
import { defaultProjectTab } from '../../lib/projectNotes'
import { CompareSheet } from './CompareSheet'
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

/** 모바일 상위 화면의 '프로젝트' 탭 본문. */
export function BrainMobileView() {
  return (
    <BrainChrome trackScroll>
      <BrainPanelContent mode="mobile" />
    </BrainChrome>
  )
}

/** 하위 호환: 데스크톱은 도킹 패널, 모바일은 상위 탭에서 그리므로 모달 오버레이는 비워 둔다. */
export function BrainOverlay() {
  return null
}

function BrainPanelContent({ mode }: { mode: 'docked' | 'mobile' }) {
  const s = useStore()
  const t = useT()
  const { back, scroller } = useBrainChrome()
  const docked = mode === 'docked'
  const tab = toBrainTab(s.brainTab)
  const pc = useProjectChanges()
  // 사용자가 탭을 직접 고른 세션. 그런 세션에서는 자동으로 탭을 바꾸지 않는다.
  const pickedFor = useRef<string | null>(null)
  // 자동 기본 탭은 세션마다 응답이 처음 도착했을 때 한 번만 맞춘다.
  const autoFor = useRef<string | null>(null)
  const execId = pc.execId
  const first = pc.data
  useEffect(() => {
    if (!execId || !first || autoFor.current === execId) return
    autoFor.current = execId
    if (pickedFor.current === execId) return
    const want = defaultProjectTab(first)
    actions.setBrainTab(want) // 이미 같은 탭이면 setBrainTab이 아무 일도 하지 않는다
  }, [execId, first])
  const [compareOpen, setCompareOpen] = useState(false)
  const canCompare = s.sessions.filter((x) => !x.archivedAt).length >= 2
  const showTabs = BRAIN_TABS.length > 1
  const scrollerRef = useRef<HTMLDivElement>(null)
  const asideRef = useRef<HTMLElement>(null)
  // 모바일 머리 유리 전환: 2층 상세(back)로 들어가면 목록 스크롤과 무관하게 0으로 둔다.
  useScrollCollapse(back ? null : scroller, asideRef)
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

  const tabItems = BRAIN_TABS.map((tb) => ({ value: tb.id, label: t(tb.labelKey) }))

  return (
    <aside
      ref={asideRef}
      data-brain=""
      data-brain-docked={docked ? '1' : '0'}
      aria-label={t('brain.header.title')}
      className={docked ? 'side-anim flex min-h-0 flex-col' : 'flex min-h-0 flex-1 flex-col'}
      style={
        docked
          ? {
              width: 'clamp(360px, 34vw, 520px)',
              height: '100%',
              margin: 0,
              flexShrink: 0,
              borderRadius: R.modal,
              background: C.cell,
              border: `0.5px solid ${C.sep}`,
              overflow: 'hidden',
            }
          : {
              background: C.bg,
              overflow: 'hidden',
            }
      }
    >
      {/* 상단 헤더 — 닫기 버튼을 절대배치 대신 헤더 줄 우측에 두어 본문 데드 스페이스를 없앤다. */}
      <header
        className={docked ? 'flex flex-col' : 'brain-head-glass flex flex-col'}
        style={{
          flexShrink: 0,
          gap: 10,
          padding: docked ? '12px 12px 10px 16px' : 'calc(env(safe-area-inset-top) + 12px) 16px 10px',
          background: docked ? C.cell : C.bg,
          borderBottom: docked ? `0.5px solid ${C.sep}` : undefined,
        }}
      >
        <div className="flex items-center" style={{ gap: 8, minWidth: 0 }}>
          {back ? (
            <button
              type="button"
              className="press hit-44 inline-flex items-center"
              onClick={back.onBack}
              style={{ gap: 2, height: 32, padding: 0, border: 'none', background: 'transparent', color: C.tint, fontSize: 15, fontWeight: 600, cursor: 'pointer', flex: 1, minWidth: 0 }}
            >
              <ChevronLeft size={18} />
              <span className="truncate">{back.label}</span>
            </button>
          ) : (
            <div className="flex min-w-0 flex-1 items-center" style={{ gap: 8 }}>
              <img src={markUrl} alt="" width={24} height={24} style={{ display: 'block', flexShrink: 0, borderRadius: 6 }} />
              <div className="min-w-0 flex-1">
                <div className="truncate" style={{ fontWeight: 700, color: C.label, fontSize: docked ? 15 : 18, letterSpacing: '-0.015em', lineHeight: 1.25 }}>
                  {pc.data?.projectName || t('brain.header.title')}
                </div>
                {pc.data?.isGit && pc.data.branch && (
                  <span
                    className="inline-flex items-center"
                    aria-label={t('project.branchLabel', { name: pc.data.branch })}
                    style={{ maxWidth: '100%', gap: 4, marginTop: 2, padding: '1px 8px', borderRadius: R.full, background: C.tintSoft, color: C.tint, fontSize: 11.5, fontWeight: 600 }}
                  >
                    <GitBranch size={12} aria-hidden style={{ flexShrink: 0 }} />
                    <span className="truncate">{pc.data.branch}</span>
                  </span>
                )}
              </div>
            </div>
          )}
          {canCompare && (
            <IconButton
              type="button"
              label={t('brain.compare.title')}
              title={t('brain.compare.title')}
              size={30}
              color={C.label2}
              lift={false}
              className="press icon-ghost hit-44"
              onClick={() => setCompareOpen(true)}
            >
              <Columns2 size={16} />
            </IconButton>
          )}
          {docked && (
            <IconButton
              type="button"
              label={t('common.close')}
              size={30}
              color={C.label2}
              lift={false}
              className="press icon-ghost hit-44"
              onClick={() => actions.closeBrain()}
            >
              <X size={16} />
            </IconButton>
          )}
        </div>
        {showTabs && !back && (
          <SegmentedControl
            items={tabItems}
            value={tab}
            onChange={(v) => { pickedFor.current = pc.execId; actions.setBrainTab(v as typeof tab) }}
            itemHeight={docked ? 30 : 34}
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
          padding: docked ? '12px 14px 14px' : '12px 14px 0',
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
        }}
      >
        <div className="scroll-glass-fade" aria-hidden />
        <div key={tab} className={dir} style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {tab === 'changes' ? <ProjectChangesView key={pc.execId ?? ''} pc={pc} docked={docked} />
            : tab === 'files' ? <ProjectFilesView key={pc.execId ?? ''} pc={pc} docked={docked} />
            : tab === 'notes' ? <ProjectNotesView key={pc.execId ?? ''} pc={pc} docked={docked} />
            : <ComingSoon />}
        </div>
      </div>
      {compareOpen && <CompareSheet onClose={() => setCompareOpen(false)} />}
    </aside>
  )
}

/** 실행 탭 자리. 각 탭이 생기면 이 안내를 그 탭 화면으로 바꾼다. */
function ComingSoon() {
  const t = useT()
  return (
    <div className="flex flex-1 flex-col items-center justify-center" style={{ gap: 4, padding: 24, textAlign: 'center' }}>
      <div style={{ fontSize: 15, fontWeight: 600, color: C.label }}>{t('project.soon.title')}</div>
      <div style={{ fontSize: 13, color: C.label2 }}>{t('project.soon.desc')}</div>
    </div>
  )
}
