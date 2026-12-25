/**
 * 파일 충돌 배너 닫기 상태(순수 함수) 시험.
 *   실행: npx tsx web/test/fileConflicts.test.ts
 */
import type { FileConflict, WorktreeConflict } from '../../shared/brain'
import {
  addDismissedConflicts,
  addDismissedWorktreeConflicts,
  visibleWorktreeConflicts,
  worktreeToken,
  conflictToken,
  parseDismissedConflicts,
  serializeDismissedConflicts,
  visibleFileConflicts,
} from '../src/lib/fileConflicts'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) pass++
  else fail++
  console.log(`${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
}

function makeConflict(path: string, seqA: number, seqB: number): FileConflict {
  return {
    cwd: '/repo/alpha',
    path,
    sessions: [
      { id: 'sess-a', title: '작업 A', provider: 'claude', seq: seqA, lastActivityAt: 200 },
      { id: 'sess-b', title: '작업 B', provider: 'codex', seq: seqB, lastActivityAt: 100 },
    ],
  }
}

{
  const c1 = makeConflict('src/app.ts', 10, 5)
  const c2 = makeConflict('src/util.ts', 12, 8)
  const all = [c1, c2]

  check('닫기 전에는 해당 세션의 충돌이 모두 보인다', visibleFileConflicts('sess-a', all, []).length === 2)
  check('관련 없는 세션에는 충돌이 안 보인다', visibleFileConflicts('sess-c', all, []).length === 0)
  check('세션 id가 없으면 빈 목록이다', visibleFileConflicts(undefined, all, []).length === 0)

  const dismissed = addDismissedConflicts([], 'sess-a', all)
  check('닫은 세션에서는 모든 충돌이 숨겨진다', visibleFileConflicts('sess-a', all, dismissed).length === 0)
  check('다른 세션의 배너는 따로 닫지 않았으므로 그대로 보인다', visibleFileConflicts('sess-b', all, dismissed).length === 2)

  // 그중 하나가 해결되어 목록에서 빠져도 남은 닫힌 충돌은 다시 뜨지 않는다.
  check('충돌 일부가 사라져도 이미 닫은 항목은 다시 안 뜬다', visibleFileConflicts('sess-a', [c1], dismissed).length === 0)

  // 같은 파일을 어느 한쪽이 새로 수정해 seq가 올라가면 새 경고로 다시 뜬다.
  const c1Updated = makeConflict('src/app.ts', 10, 9)
  const afterEdit = visibleFileConflicts('sess-a', [c1Updated, c2], dismissed)
  check('파일이 새로 수정돼 seq가 바뀌면 그 충돌이 다시 보인다', afterEdit.length === 1 && afterEdit[0]?.path === 'src/app.ts', afterEdit)

  // 새 파일 충돌이 추가되면 그 새 파일만 보인다.
  const c3 = makeConflict('src/new.ts', 15, 2)
  const afterNew = visibleFileConflicts('sess-a', [c1, c2, c3], dismissed)
  check('새 파일 충돌이 생기면 새 항목만 보인다', afterNew.length === 1 && afterNew[0]?.path === 'src/new.ts', afterNew)
}

{
  // 참여 세션 순서가 달라져도 토큰은 같다.
  const c1 = makeConflict('src/app.ts', 10, 5)
  const c1Reversed: FileConflict = { ...c1, sessions: [...c1.sessions].reverse() }
  check('세션 배열 순서가 바뀌어도 같은 토큰이다', conflictToken('sess-a', c1) === conflictToken('sess-a', c1Reversed))
}

{
  // 직렬화/파싱 왕복 및 오류 방어 + 상한(200개) 유지.
  const many = Array.from({ length: 250 }, (_, i) => `tok-${i}`)
  const saved = serializeDismissedConflicts(many)
  const loaded = parseDismissedConflicts(saved)
  check('저장 상한 200개에서 최근 항목만 남긴다', loaded.length === 200 && loaded[0] === 'tok-50' && loaded[199] === 'tok-249', { len: loaded.length, first: loaded[0], last: loaded[199] })
  check('깨진 JSON은 빈 배열로 안전하게 읽는다', parseDismissedConflicts('{broken').length === 0)
  check('비문자열 항목은 걸러낸다', parseDismissedConflicts(JSON.stringify(['ok', 123, '', null])).join(',') === 'ok')
}

{
  // 복사본 간 예보: 정렬, 닫기, 겹침에서 충돌로 바뀜, 같은 폴더 토큰과의 분리.
  const make = (path: string, conflict: boolean): WorktreeConflict => ({
    path,
    workspaceSource: '/repo/alpha',
    conflict,
    sessions: makeConflict(path, 10, 5).sessions,
    suggestedFirstSessionId: 'sess-b',
  })
  const all = [make('a.ts', false), make('b.ts', true)]
  check('실제 충돌이 겹침보다 앞에 보인다', visibleWorktreeConflicts('sess-a', all, []).map((c) => c.path).join() === 'b.ts,a.ts')
  check('관련 없는 세션과 세션 없음은 비어 있다', visibleWorktreeConflicts('sess-c', all, []).length === 0 && visibleWorktreeConflicts(undefined, all, []).length === 0)
  const dismissed = addDismissedWorktreeConflicts([], 'sess-a', all)
  check('닫으면 숨겨진다', visibleWorktreeConflicts('sess-a', all, dismissed).length === 0)
  check('겹침이 충돌로 바뀌면 다시 보인다', visibleWorktreeConflicts('sess-a', [make('a.ts', true)], dismissed).length === 1)
  check('같은 폴더 충돌 토큰과 섞이지 않는다', worktreeToken('sess-a', make('a.ts', false)) !== conflictToken('sess-a', { cwd: '/repo/alpha', path: 'a.ts', sessions: make('a.ts', false).sessions }))
}

console.log(`\n결과: ${pass} 통과, ${fail} 실패`)
if (fail > 0) process.exit(1)
