// 프로젝트 패널의 대상(세션 기준 vs 폴더 기준) 추상화와 모바일 프로젝트 목록·복사본 선택 순수 로직.
import type {
  ProjectCommandsSaveBody,
  ProjectListItem,
  ProjectNotesSaveBody,
  ProjectCheckoutBody,
  ProjectPrCreateBody,
  ProjectPushBody,
  WorktreeSetup,
} from '@shared/project'
import { api } from './api'
import { folderName, normalizeFolder } from './sessionGroups'
import type { SessionListItem, WorkspaceRoom } from './types'

export type ProjectTarget =
  | {
      kind: 'session'
      execId: string
      roomId: string | null
      folderPath?: string
    }
  | {
      kind: 'folder'
      /** 지금 보고 있는 작업 폴더(원본 폴더 또는 격리 작업 복사본 폴더). */
      folderPath: string
      /** 원본 프로젝트 폴더(복사본일 때는 원본 경로, 원본일 때는 folderPath와 같음). */
      rootPath: string
      /** 이 폴더와 연결할 세션(격리 복사본 세션 또는 해당 프로젝트의 대표 세션). 없으면 null. */
      execId: string | null
      roomId: string | null
    }

/** 패널 하위 뷰의 리마운트 키. 대상이 바뀌면 펼침·초안 상태를 초기화한다. */
export function targetKey(t: ProjectTarget | null): string {
  if (!t) return ''
  if (t.kind === 'session') return `s:${t.execId}`
  return `f:${t.folderPath}:${t.execId ?? ''}`
}

/** 대상이 폴더 기반이든 세션 기반이든 동일한 인터페이스로 서버 API를 호출한다. */
export const projectTargetApi = {
  changes: (t: ProjectTarget) =>
    t.kind === 'session'
      ? api.projectChanges(t.execId)
      : api.folderProjectChanges(t.folderPath, t.execId ?? undefined),
  diff: (t: ProjectTarget, file: string, staged: boolean) =>
    t.kind === 'session'
      ? api.projectDiff(t.execId, file, staged)
      : api.folderProjectDiff(t.folderPath, file, staged, t.execId ?? undefined),
  stage: (t: ProjectTarget, body: { paths?: string[]; all?: boolean }) =>
    t.kind === 'session'
      ? api.projectStage(t.execId, body)
      : api.folderProjectStage(t.folderPath, body),
  unstage: (t: ProjectTarget, body: { paths?: string[]; all?: boolean }) =>
    t.kind === 'session'
      ? api.projectUnstage(t.execId, body)
      : api.folderProjectUnstage(t.folderPath, body),
  discard: (t: ProjectTarget, body: { path: string; untracked?: boolean }) =>
    t.kind === 'session'
      ? api.projectDiscard(t.execId, body)
      : api.folderProjectDiscard(t.folderPath, { file: body.path, untracked: body.untracked }),
  commit: (t: ProjectTarget, message: string) =>
    t.kind === 'session'
      ? api.projectCommit(t.execId, message)
      : api.folderProjectCommit(t.folderPath, message),
  branches: (t: ProjectTarget) =>
    t.kind === 'session' ? api.projectBranches(t.execId) : api.folderProjectBranches(t.folderPath),
  checkout: (t: ProjectTarget, body: ProjectCheckoutBody) =>
    t.kind === 'session' ? api.projectCheckout(t.execId, body) : api.folderProjectCheckout(t.folderPath, body),
  push: (t: ProjectTarget, body: ProjectPushBody) =>
    t.kind === 'session' ? api.projectPush(t.execId, body) : api.folderProjectPush(t.folderPath, body),
  pr: (t: ProjectTarget) =>
    t.kind === 'session' ? api.projectPr(t.execId) : api.folderProjectPr(t.folderPath),
  createPr: (t: ProjectTarget, body: ProjectPrCreateBody) =>
    t.kind === 'session' ? api.createProjectPr(t.execId, body) : api.createFolderProjectPr(t.folderPath, body),
  ciFailedLog: (t: ProjectTarget) =>
    t.kind === 'session' ? api.projectCiFailedLog(t.execId) : api.folderProjectCiFailedLog(t.folderPath),
  worktreeSetup: (t: ProjectTarget) =>
    t.kind === 'session' ? api.projectWorktreeSetup(t.execId) : api.folderWorktreeSetup(t.folderPath),
  saveWorktreeSetup: (t: ProjectTarget, body: WorktreeSetup) =>
    t.kind === 'session' ? api.saveProjectWorktreeSetup(t.execId, body) : api.saveFolderWorktreeSetup(t.folderPath, body),
  notes: (t: ProjectTarget) =>
    t.kind === 'session'
      ? api.projectNotes(t.execId)
      : api.folderProjectNotes(t.rootPath),
  saveNotes: (t: ProjectTarget, body: ProjectNotesSaveBody) =>
    t.kind === 'session'
      ? api.saveProjectNotes(t.execId, body)
      : api.saveFolderProjectNotes(t.rootPath, body),
  commands: (t: ProjectTarget) =>
    t.kind === 'session'
      ? api.projectCommands(t.execId)
      : api.folderProjectCommands(t.folderPath, t.execId ?? undefined),
  saveCommands: (t: ProjectTarget, body: ProjectCommandsSaveBody) =>
    t.kind === 'session'
      ? api.saveProjectCommands(t.execId, body)
      : api.saveFolderProjectCommands(t.folderPath, body, t.execId ?? undefined),
  runCommand: (t: ProjectTarget, command: string) =>
    t.kind === 'session'
      ? api.runProjectCommand(t.execId, command)
      : api.runFolderProjectCommand(t.folderPath, command, t.execId ?? undefined),
  cancelCommand: (t: ProjectTarget) =>
    t.kind === 'session'
      ? api.cancelProjectCommand(t.execId)
      : api.cancelFolderProjectCommand(t.folderPath, t.execId ?? undefined),
  commandStreamUrl: (t: ProjectTarget) =>
    t.kind === 'session'
      ? `/api/project/${encodeURIComponent(t.execId)}/commands/stream`
      : `/api/project/folder/commands/stream?${new URLSearchParams({ path: t.folderPath, ...(t.execId ? { sessionId: t.execId } : {}) })}`,
  files: (t: ProjectTarget) =>
    t.kind === 'session'
      ? api.workspaceFiles(t.execId)
      : api.folderWorkspaceFiles(t.folderPath),
  fileContent: (t: ProjectTarget, file: string) =>
    t.kind === 'session'
      ? api.workspaceFile(t.execId, file)
      : api.folderWorkspaceFile(t.folderPath, file),
  fileTree: (t: ProjectTarget, dir = '') =>
    t.kind === 'session'
      ? api.projectFileTree(t.execId, dir)
      : api.folderProjectFileTree(t.folderPath, dir),
}

export type ProjectWorktreeChoice = {
  /** 선택지 식별자('root' 또는 격리 복사본 세션의 실행 id). */
  id: string
  /** 이 선택지가 가리키는 실제 작업 폴더 경로. */
  folderPath: string
  /** 표시 이름(복사본이면 세션 제목, 원본이면 빈 문자열 — 화면이 번역 문구로 채움). */
  label: string
  isRoot: boolean
  execId: string | null
  roomId: string | null
}

export type ProjectSummaryRow = ProjectListItem & {
  sessionCount: number
  waitingCount: number
  runningCount: number
  copyCount: number
  latestRoomId: string | null
  latestExecId: string | null
}

function sessionRootKey(s: Pick<SessionListItem, 'workspaceSource' | 'cwd'>): string {
  return normalizeFolder(s.workspaceSource || s.cwd)
}

function roomActivityTs(r: WorkspaceRoom, s?: SessionListItem): number {
  return Math.max(r.lastActivityAt ?? 0, r.lastInputAt ?? 0, s?.lastActivityAt ?? 0, s?.lastInputAt ?? 0, s?.createdAt ?? 0)
}

/**
 * 서버의 프로젝트 요약 목록과 클라이언트의 실시간 세션 상태를 합친다.
 * 서버 목록에 아직 반영되지 않은 방금 만든 세션의 프로젝트도 빠지지 않게 보완한다.
 */
export function mergeProjectListWithRooms(
  serverItems: readonly ProjectListItem[],
  rooms: readonly WorkspaceRoom[],
  sessions: readonly SessionListItem[],
): ProjectSummaryRow[] {
  const sessById = new Map(sessions.map((s) => [s.id, s]))
  const stats = new Map<
    string,
    {
      path: string
      sessionCount: number
      waitingCount: number
      runningCount: number
      copyCount: number
      latestTs: number
      latestRoomId: string | null
      latestExecId: string | null
    }
  >()

  for (const r of rooms) {
    if (r.archivedAt) continue
    const s = r.sourceSessionId ? sessById.get(r.sourceSessionId) : undefined
    const key = s ? sessionRootKey(s) : normalizeFolder(r.cwd)
    if (!key) continue
    const ts = roomActivityTs(r, s)
    let st = stats.get(key)
    if (!st) {
      st = {
        path: key,
        sessionCount: 0,
        waitingCount: 0,
        runningCount: 0,
        copyCount: 0,
        latestTs: -1,
        latestRoomId: null,
        latestExecId: null,
      }
      stats.set(key, st)
    }
    st.sessionCount++
    if (r.attention === 'waiting') st.waitingCount++
    if (r.attention === 'running' || r.attention === 'background') st.runningCount++
    if (s?.isolated) st.copyCount++
    if (ts >= st.latestTs && r.status !== 'corrupted') {
      st.latestTs = ts
      st.latestRoomId = r.id
      st.latestExecId = s?.id ?? r.sourceSessionId ?? null
    }
  }

  const seen = new Set<string>()
  const out: ProjectSummaryRow[] = []

  for (const item of serverItems) {
    const key = normalizeFolder(item.path)
    if (!key || seen.has(key)) continue
    seen.add(key)
    const st = stats.get(key)
    out.push({
      ...item,
      path: key,
      name: item.name || folderName(key),
      lastActivityAt: Math.max(item.lastActivityAt, st && st.latestTs > 0 ? st.latestTs : 0),
      sessionCount: st?.sessionCount ?? 0,
      waitingCount: st?.waitingCount ?? 0,
      runningCount: st?.runningCount ?? 0,
      copyCount: st?.copyCount ?? 0,
      latestRoomId: st?.latestRoomId ?? null,
      latestExecId: st?.latestExecId ?? null,
    })
  }

  for (const [key, st] of stats) {
    if (seen.has(key)) continue
    out.push({
      path: key,
      name: folderName(key),
      pinned: false,
      isGit: false,
      isHome: false,
      changedCount: 0,
      openTodoCount: 0,
      hasNotes: false,
      lastActivityAt: Math.max(0, st.latestTs),
      sessionCount: st.sessionCount,
      waitingCount: st.waitingCount,
      runningCount: st.runningCount,
      copyCount: st.copyCount,
      latestRoomId: st.latestRoomId,
      latestExecId: st.latestExecId,
    })
  }

  out.sort((a, b) => {
    if (b.lastActivityAt !== a.lastActivityAt) return b.lastActivityAt - a.lastActivityAt
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  })

  return out
}

/**
 * 한 프로젝트 안에서 선택할 수 있는 작업 위치 목록(원본 폴더 + 격리 작업 복사본들).
 * 복사본이 하나도 없으면 길이 1(원본 폴더만)을 돌려준다.
 */
export function worktreeChoices(
  rootPath: string,
  rooms: readonly WorkspaceRoom[],
  sessions: readonly SessionListItem[],
): ProjectWorktreeChoice[] {
  const rootKey = normalizeFolder(rootPath)
  const sessById = new Map(sessions.map((s) => [s.id, s]))

  let latestRootRoom: { roomId: string; execId: string | null; ts: number } | null = null
  const copies: { choice: ProjectWorktreeChoice; ts: number }[] = []

  for (const r of rooms) {
    if (r.archivedAt || r.status === 'corrupted') continue
    const s = r.sourceSessionId ? sessById.get(r.sourceSessionId) : undefined
    const key = s ? sessionRootKey(s) : normalizeFolder(r.cwd)
    if (key !== rootKey) continue
    const ts = roomActivityTs(r, s)
    if (s?.isolated && s.cwd) {
      copies.push({
        ts,
        choice: {
          id: s.id,
          folderPath: normalizeFolder(s.cwd),
          label: r.title || s.displayName || '',
          isRoot: false,
          execId: s.id,
          roomId: r.id,
        },
      })
    } else if (!latestRootRoom || ts >= latestRootRoom.ts) {
      latestRootRoom = { roomId: r.id, execId: s?.id ?? r.sourceSessionId ?? null, ts }
    }
  }

  copies.sort((a, b) => b.ts - a.ts)

  return [
    {
      id: 'root',
      folderPath: rootKey,
      label: '',
      isRoot: true,
      execId: latestRootRoom?.execId ?? null,
      roomId: latestRootRoom?.roomId ?? null,
    },
    ...copies.map((c) => c.choice),
  ]
}

/**
 * 모바일 프로젝트 탭의 3단계 뒤로 가기 결정.
 * 파일 뷰어(3층)가 열려 있으면 파일 목록(2층)으로,
 * 그렇지 않고 프로젝트 상세(2층)에 있으면 프로젝트 목록(1층)으로 돌아간다.
 */
export function resolveMobileProjectBack<T extends { label: string; onBack: () => void }>(
  innerBack: T | null,
  listBack: T | null,
): T | null {
  return innerBack ?? listBack
}
