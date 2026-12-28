// 모바일 하단 「프로젝트」 탭 1층 — 프로젝트 목록 화면.
//   세션이 있는 프로젝트 폴더와 사용자가 직접 추가(고정)한 폴더를 최근 활동 순으로 보여 주고,
//   항목을 누르면 2층 상세 화면(변경 · 파일 · 실행 · 메모)으로 들어간다.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Folder, FolderGit2, FolderPlus, GitBranch, X } from 'lucide-react'
import type { ProjectListItem } from '@shared/project'
import { C, R } from '../../design/tokens'
import { api } from '../../lib/api'
import { useT } from '../../lib/i18n'
import { errMsg } from '../../lib/errors'
import { mergeProjectListWithRooms, type ProjectSummaryRow } from '../../lib/projectTarget'
import { actions, useStore } from '../../lib/store'
import { AttentionDot, Button, IconButton } from '../ui'
import { HomeGlass } from '../shell/HomeHead'
import { HOME_HEAD_H } from '../shell/homeLayout'
import { PullRefreshIndicator } from '../shell/PullRefreshIndicator'
import { usePullToRefresh } from '../shell/usePullToRefresh'
import { useScrollCollapse } from '../shell/useScrollCollapse'
import { Group, PanelFailed, PanelState, RowLine, RowsSkeleton } from './Bits'
import { ProjectAddFolderModal } from './ProjectAddFolderModal'

export function ProjectListView({ onPick }: { onPick: (folderPath: string) => void }) {
  const s = useStore()
  const t = useT()
  const [serverItems, setServerItems] = useState<ProjectListItem[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [adding, setAdding] = useState(false)
  const [unpinning, setUnpinning] = useState<string | null>(null)

  const wrapRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null)
  const setScroller = useCallback((el: HTMLDivElement | null) => {
    scrollRef.current = el
    setScrollEl(el)
  }, [])
  useScrollCollapse(scrollEl, wrapRef)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await api.projectList()
      setServerItems(r.projects)
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [])

  // 처음 마운트될 때와 「프로젝트」 탭으로 돌아올 때마다 목록 요약을 새로 읽는다.
  useEffect(() => {
    if (s.mobileTopTab !== 'review' || s.mobileProjectPath) return
    let alive = true
    api.projectList()
      .then((r) => {
        if (!alive) return
        setServerItems(r.projects)
        setFailed(false)
      })
      .catch(() => {
        if (alive) setFailed(true)
      })
    return () => { alive = false }
  }, [s.mobileTopTab, s.mobileProjectPath])

  const onPullRefresh = useCallback(async () => {
    await Promise.all([actions.refreshSessions(), load()])
  }, [load])
  const pull = usePullToRefresh(scrollRef, onPullRefresh, s.isNarrow)

  const rows = useMemo(
    () => mergeProjectListWithRooms(serverItems ?? [], s.rooms, s.sessions),
    [serverItems, s.rooms, s.sessions],
  )

  const unpin = async (row: ProjectSummaryRow) => {
    if (unpinning) return
    setUnpinning(row.path)
    try {
      const r = await api.unpinProject(row.path)
      setServerItems(r.projects)
      actions.showNotice({ title: t('project.list.removed'), message: row.name })
    } catch (e) {
      actions.showError(errMsg(e))
    } finally {
      setUnpinning(null)
    }
  }

  return (
    <div ref={wrapRef} data-mobile-projects="" className="relative flex min-h-0 flex-1 flex-col" style={{ background: C.bg }}>
      <HomeGlass />
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <PullRefreshIndicator state={pull} topOffset={HOME_HEAD_H} />
        <div
          ref={setScroller}
          className="scroll-area flex flex-1 flex-col overflow-y-auto"
          style={{ gap: 12, padding: `calc(${HOME_HEAD_H} + 2px) 14px calc(16px + var(--mobile-tabbar-h))` }}
        >
          <div className="flex items-center justify-end" style={{ minHeight: 36 }}>
            <button
              type="button"
              data-project-add-folder=""
              className="press hit-44 inline-flex items-center"
              onClick={() => setAdding(true)}
              style={{
                gap: 6,
                height: 36,
                padding: '0 13px',
                border: 'none',
                borderRadius: R.full,
                background: C.tintSoft,
                color: C.tint,
                fontSize: 13.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <FolderPlus size={16} aria-hidden />
              <span>{t('project.list.addFolder')}</span>
            </button>
          </div>

          {failed && rows.length > 0 && (
            <div role="status" className="flex items-center" style={{ gap: 8 }}>
              <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: C.attn }}>{t('project.list.loadFailed')}</span>
              <Button tone="gray" height={44} busy={loading} onClick={() => void load()}>{t('project.retry')}</Button>
            </div>
          )}

          {serverItems === null && !failed && rows.length === 0 ? (
            <RowsSkeleton rows={4} />
          ) : failed && rows.length === 0 ? (
            <PanelFailed title={t('project.list.loadFailed')} busy={loading} onRetry={() => void load()} />
          ) : rows.length === 0 ? (
            <PanelState
              Icon={FolderGit2}
              title={t('project.list.emptyTitle')}
              desc={t('project.list.emptyDesc')}
              action={
                <div className="flex flex-wrap items-center justify-center" style={{ gap: 8 }}>
                  <Button tone="primary" height={44} paddingX={20} fontSize={14.5} onClick={() => setAdding(true)}>
                    {t('project.list.addFolder')}
                  </Button>
                  <Button tone="gray" height={44} paddingX={20} fontSize={14.5} onClick={() => actions.openModal()}>
                    {t('project.list.startSession')}
                  </Button>
                </div>
              }
            />
          ) : (
            <Group>
              {rows.map((row, i) => (
                <div key={row.path}>
                  <RowLine index={i} />
                  <ProjectRow
                    row={row}
                    onPick={() => onPick(row.path)}
                    unpinning={unpinning === row.path}
                    unpinDisabled={!!unpinning}
                    onUnpin={row.pinned && row.sessionCount === 0 ? () => void unpin(row) : undefined}
                  />
                </div>
              ))}
            </Group>
          )}
        </div>
      </div>

      {adding && (
        <ProjectAddFolderModal
          onClose={() => setAdding(false)}
          onAdded={(folderPath) => {
            setAdding(false)
            void load()
            onPick(folderPath)
          }}
        />
      )}
    </div>
  )
}

function ProjectRow({
  row,
  onPick,
  onUnpin,
  unpinning,
  unpinDisabled,
}: {
  row: ProjectSummaryRow
  onPick: () => void
  onUnpin?: () => void
  unpinning?: boolean
  /** 다른 줄을 해제하는 중에도 누를 수 없다. */
  unpinDisabled?: boolean
}) {
  const t = useT()
  const Icon = row.isGit ? FolderGit2 : Folder
  const hasMetaBadges = row.changedCount > 0 || row.openTodoCount > 0 || row.waitingCount > 0 || row.runningCount > 0 || row.copyCount > 0

  return (
    <div className="flex items-center" style={{ paddingRight: 8 }}>
      <button
        type="button"
        data-project-row={row.path}
        className="press-row flex min-w-0 flex-1 items-center text-left"
        onClick={onPick}
        style={{
          gap: 12,
          minHeight: 64,
          padding: '12px 8px 12px 14px',
          border: 'none',
          background: 'transparent',
          cursor: 'pointer',
          color: C.label,
        }}
      >
        <span
          aria-hidden
          style={{
            width: 38,
            height: 38,
            borderRadius: 11,
            background: row.isGit ? C.tintSoft : C.fill,
            color: row.isGit ? C.tint : C.label2,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <Icon size={19} />
        </span>

        <span className="flex min-w-0 flex-1 flex-col" style={{ gap: 4 }}>
          <span className="flex min-w-0 items-center" style={{ gap: 7 }}>
            <span className="truncate" style={{ fontSize: 15.5, fontWeight: 600, letterSpacing: '-0.01em', color: C.label }}>
              {row.name}
            </span>
            {row.isGit && row.branch && (
              <span
                className="inline-flex items-center"
                style={{
                  maxWidth: '45%',
                  gap: 3,
                  padding: '1px 7px',
                  borderRadius: R.full,
                  background: C.fill,
                  color: C.label2,
                  fontSize: 11.5,
                  fontWeight: 500,
                  flexShrink: 0,
                }}
              >
                <GitBranch size={11} aria-hidden style={{ flexShrink: 0 }} />
                <span className="truncate">{row.branch}</span>
              </span>
            )}
          </span>

          <span className="flex flex-wrap items-center tabular-nums" style={{ gap: 6, fontSize: 12.5, color: C.label2, lineHeight: 1.35 }}>
            {row.waitingCount > 0 && (
              <span className="inline-flex items-center" style={{ gap: 4, color: C.attn, fontWeight: 600 }}>
                <AttentionDot attention="waiting" size={7} />
                {t('project.list.badgeWaiting', { n: row.waitingCount })}
              </span>
            )}
            {row.runningCount > 0 && (
              <span style={{ color: C.tint, fontWeight: 600 }}>
                {t('project.list.badgeRunning', { n: row.runningCount })}
              </span>
            )}
            {row.changedCount > 0 && (
              <span style={{ color: C.attn, fontWeight: 500 }}>
                {t('project.list.badgeChanges', { n: row.changedCount })}
              </span>
            )}
            {row.openTodoCount > 0 && (
              <span style={{ color: C.label2 }}>
                {t('project.list.badgeTodos', { n: row.openTodoCount })}
              </span>
            )}
            {row.copyCount > 0 && (
              <span style={{ color: C.label3 }}>
                {t('project.list.badgeCopies', { n: row.copyCount })}
              </span>
            )}
            {row.sessionCount > 0 ? (
              <span style={{ color: C.label3 }}>
                {t('project.list.badgeSessions', { n: row.sessionCount })}
              </span>
            ) : !hasMetaBadges && (
              <span style={{ color: C.label3 }}>
                {t('project.list.noSessions')}
              </span>
            )}
          </span>
        </span>

        <ChevronRight size={18} aria-hidden style={{ color: C.label3, flexShrink: 0 }} />
      </button>

      {onUnpin && (
        <IconButton
          type="button"
          label={t('project.list.unpin')}
          title={t('project.list.unpin')}
          size={36}
          color={C.label3}
          lift={false}
          busy={unpinning}
          disabled={unpinDisabled}
          className="press icon-ghost hit-44"
          onClick={onUnpin}
        >
          <X size={16} />
        </IconButton>
      )}
    </div>
  )
}
