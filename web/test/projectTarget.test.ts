/**
 * 모바일 프로젝트 목록 병합·격리 복사본 선택·3단계 뒤로 가기 순수 로직 시험.
 *   실행: npx tsx web/test/projectTarget.test.ts
 */
import type { ProjectListItem } from '../../shared/project'
import type { SessionListItem, WorkspaceRoom } from '../src/lib/types'
import {
  mergeProjectListWithRooms,
  projectTargetApi,
  resolveMobileProjectBack,
  targetKey,
  worktreeChoices,
} from '../src/lib/projectTarget'
import { ciFixPrompt } from '../src/lib/projectChanges'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) pass++
  else fail++
  console.log(`${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
}

function makeRoom(over: Partial<WorkspaceRoom>): WorkspaceRoom {
  return {
    id: 'dm:s1',
    kind: 'dm',
    title: '세션 1',
    cwd: '/repo/alpha',
    status: 'active',
    sourceSessionId: 's1',
    lastActivityAt: 1000,
    ...over,
  } as WorkspaceRoom
}

function makeSession(over: Partial<SessionListItem>): SessionListItem {
  return {
    id: 's1',
    cwd: '/repo/alpha',
    provider: 'claude',
    status: 'active',
    createdAt: 500,
    lastActivityAt: 1000,
    ...over,
  } as SessionListItem
}

function makeProject(over: Partial<ProjectListItem>): ProjectListItem {
  return {
    path: '/repo/alpha',
    name: 'alpha',
    pinned: false,
    isGit: true,
    isHome: false,
    branch: 'main',
    changedCount: 2,
    openTodoCount: 1,
    hasNotes: true,
    lastActivityAt: 1000,
    ...over,
  }
}

{
  const items = [
    makeProject({ path: '/repo/alpha', name: 'alpha', lastActivityAt: 1000 }),
    makeProject({ path: '/repo/beta', name: 'beta', pinned: true, changedCount: 0, openTodoCount: 3, lastActivityAt: 500 }),
  ]
  const rooms = [
    makeRoom({ id: 'dm:s1', sourceSessionId: 's1', cwd: '/repo/alpha', attention: 'waiting', lastActivityAt: 2000 }),
    makeRoom({ id: 'dm:s2', sourceSessionId: 's2', cwd: '/repo/alpha-copy', attention: 'running', lastActivityAt: 1500 }),
    makeRoom({ id: 'dm:s3', sourceSessionId: 's3', cwd: '/repo/gamma', lastActivityAt: 3000 }),
    makeRoom({ id: 'dm:arch', sourceSessionId: 's-arch', cwd: '/repo/archived', archivedAt: 100 }),
  ]
  const sessions = [
    makeSession({ id: 's1', cwd: '/repo/alpha', lastActivityAt: 2000 }),
    makeSession({ id: 's2', cwd: '/repo/alpha-copy', workspaceSource: '/repo/alpha', isolated: true, lastActivityAt: 1500 }),
    makeSession({ id: 's3', cwd: '/repo/gamma', lastActivityAt: 3000 }),
    makeSession({ id: 's-arch', cwd: '/repo/archived' }),
  ]

  const merged = mergeProjectListWithRooms(items, rooms, sessions)
  check('보관된 세션 제외·방금 만든 gamma 보완 → 총 3개', merged.length === 3, merged.map((x) => x.name))
  check('최근 활동 순 정렬(gamma → alpha → beta)', merged.map((x) => x.name).join(',') === 'gamma,alpha,beta', merged.map((x) => x.name))
  const alpha = merged.find((x) => x.name === 'alpha')!
  check('alpha 실시간 집계(세션2·대기1·작업중1·복사본1)', alpha.sessionCount === 2 && alpha.waitingCount === 1 && alpha.runningCount === 1 && alpha.copyCount === 1, alpha)
  check('alpha 최신 방 id 연결', alpha.latestRoomId === 'dm:s1' && alpha.latestExecId === 's1', alpha)
  const beta = merged.find((x) => x.name === 'beta')!
  check('세션 0개 고정 폴더 유지', beta.pinned && beta.sessionCount === 0 && beta.openTodoCount === 3, beta)
}

{
  const rooms = [
    makeRoom({ id: 'dm:root', sourceSessionId: 'root1', cwd: '/repo/alpha', lastActivityAt: 1000 }),
    makeRoom({ id: 'dm:c1', sourceSessionId: 'copy1', title: '기능 A', cwd: '/worktrees/c1', lastActivityAt: 2000 }),
    makeRoom({ id: 'dm:c2', sourceSessionId: 'copy2', title: '기능 B', cwd: '/worktrees/c2', lastActivityAt: 3000 }),
  ]
  const sessions = [
    makeSession({ id: 'root1', cwd: '/repo/alpha', lastActivityAt: 1000 }),
    makeSession({ id: 'copy1', cwd: '/worktrees/c1', workspaceSource: '/repo/alpha', isolated: true, lastActivityAt: 2000 }),
    makeSession({ id: 'copy2', cwd: '/worktrees/c2', workspaceSource: '/repo/alpha', isolated: true, lastActivityAt: 3000 }),
  ]

  const choices = worktreeChoices('/repo/alpha', rooms, sessions)
  check('원본 + 복사본 2개 = 3개 선택지', choices.length === 3, choices)
  check('첫 항목은 원본 폴더', choices[0].isRoot && choices[0].folderPath === '/repo/alpha' && choices[0].roomId === 'dm:root', choices[0])
  check('복사본은 최신 활동 순(기능 B → 기능 A)', choices[1].label === '기능 B' && choices[2].label === '기능 A', choices.slice(1))

  const single = worktreeChoices('/repo/empty', rooms, sessions)
  check('세션이 없어도 원본 폴더 1개 반환', single.length === 1 && single[0].isRoot && single[0].execId === null, single)
}

{
  const listBack = { label: '프로젝트', onBack: () => {} }
  const fileBack = { label: '파일', onBack: () => {} }
  check('3층 파일 뷰어 열림 시 파일 뒤로 가기 우선', resolveMobileProjectBack(fileBack, listBack)?.label === '파일')
  check('2층 상세에서는 프로젝트 목록 뒤로 가기', resolveMobileProjectBack(null, listBack)?.label === '프로젝트')
  check('둘 다 없으면 null', resolveMobileProjectBack(null, null) === null)
}

{
  check('세션 대상 키', targetKey({ kind: 'session', execId: 'abc', roomId: 'dm:abc' }) === 's:abc')
  check('폴더 대상 키', targetKey({ kind: 'folder', folderPath: '/repo/a', rootPath: '/repo/a', execId: null, roomId: null }) === 'f:/repo/a:')
  check('null 대상 키', targetKey(null) === '')
}

{
  const text = ciFixPrompt('고쳐 주세요', { title: 'CI: test', url: 'https://example.com/run/1' }, 'a\n````\nb\n')
  check('CI 요청 글은 로그 안의 백틱보다 긴 울타리를 쓴다', text.includes('`````\na\n````\nb\n`````'), text)
  check('CI 요청 글에 요청 문장과 실행 주소가 있다', text.startsWith('고쳐 주세요') && text.includes('https://example.com/run/1'))
}

async function apiPaths() {
  const seen: string[] = []
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    seen.push(`${init?.method ?? 'GET'} ${url} ${(init?.body as string) ?? ''}`.trim())
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  const sess = { kind: 'session', execId: 's1', roomId: null } as const
  const dir = { kind: 'folder', folderPath: '/repo/a', rootPath: '/repo/a', execId: null, roomId: null } as const
  await projectTargetApi.branches(sess)
  await projectTargetApi.push(dir, { branch: 'x', setUpstream: true })
  await projectTargetApi.pr(dir)
  await projectTargetApi.ciFailedLog(sess)
  await projectTargetApi.saveWorktreeSetup(dir, { copyPaths: ['.env'] })
  const want = [
    'GET /api/project/s1/git/branches',
    'POST /api/project/folder/git/push {"path":"/repo/a","branch":"x","setUpstream":true}',
    'GET /api/project/folder/git/pr?path=%2Frepo%2Fa',
    'POST /api/project/s1/git/ci-failed-log {}',
    'PUT /api/project/folder/worktree-setup {"path":"/repo/a","copyPaths":[".env"]}',
  ]
  check('원격 Git API 경로와 본문', JSON.stringify(seen) === JSON.stringify(want), seen)
}

await apiPaths()

console.log(`\n${pass} 통과, ${fail} 실패`)
if (fail) process.exit(1)
