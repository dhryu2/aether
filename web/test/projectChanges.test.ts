/**
 * 프로젝트 패널 변경 탭의 순수 계산 시험.
 *   실행: npx tsx web/test/projectChanges.test.ts
 */
import type { ProjectGitFile } from '../../shared/project'
import {
  canCommit,
  changeGroups,
  changeKey,
  changedFileCount,
  discardStep,
  mentionText,
  splitPath,
  statusBadge,
  suggestStageAll,
} from '../src/lib/projectChanges'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) pass++
  else fail++
  console.log(`${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
}

function f(path: string, status: ProjectGitFile['status'], staged = false): ProjectGitFile {
  return { path, status, staged }
}

{
  const res = { staged: [f('a.ts', 'M', true)], unstaged: [f('b.ts', 'M')], untracked: [f('c.ts', '?')] }
  check('항목 있는 그룹을 정해진 순서로 낸다', changeGroups(res).map((g) => g.id).join() === 'staged,unstaged,untracked')
  check('빈 그룹은 뺀다', changeGroups({ staged: [], unstaged: [f('b.ts', 'M')], untracked: [] }).map((g) => g.id).join() === 'unstaged')
  check('모두 비면 그룹이 없다', changeGroups({ staged: [], unstaged: [], untracked: [] }).length === 0)
  check('변경 파일 수는 세 그룹의 합이다', changedFileCount(res) === 3)
  check('스테이징 0개에 변경이 있으면 모두 스테이징을 권한다', suggestStageAll({ ...res, staged: [] }))
  check('스테이징된 파일이 있으면 권하지 않는다', !suggestStageAll(res))
  check('변경이 없으면 권하지 않는다', !suggestStageAll({ staged: [], unstaged: [], untracked: [] }))
}

{
  check('같은 경로도 그룹이 다르면 키가 다르다', changeKey('staged', 'a.ts') !== changeKey('unstaged', 'a.ts'))
  check('경로를 파일명과 폴더로 나눈다', JSON.stringify(splitPath('src/lib/a.ts')) === JSON.stringify({ name: 'a.ts', dir: 'src/lib' }))
  check('폴더가 없으면 dir이 비어 있다', splitPath('a.ts').dir === '' && splitPath('a.ts').name === 'a.ts')
}

{
  check('M은 주황', statusBadge('M').tone === 'attn' && statusBadge('M').letter === 'M')
  check('A와 ?는 초록', statusBadge('A').tone === 'ok' && statusBadge('?').tone === 'ok')
  check('D는 빨강', statusBadge('D').tone === 'del')
  check('R은 파랑', statusBadge('R').tone === 'tint')
  check('?는 글자 ?와 낭독 키가 있다', statusBadge('?').letter === '?' && statusBadge('?').labelKey === 'project.status.untracked')
}

{
  const first = discardStep(null, 'unstaged:a.ts')
  check('첫 번째 누름은 대기만 한다', first.armed === 'unstaged:a.ts' && !first.run)
  const second = discardStep(first.armed, 'unstaged:a.ts')
  check('같은 파일을 한 번 더 누르면 실행한다', second.run && second.armed === null)
  const other = discardStep(first.armed, 'unstaged:b.ts')
  check('다른 파일을 누르면 대기 대상만 바뀐다', !other.run && other.armed === 'unstaged:b.ts')
}

{
  check('메시지와 스테이징 파일이 있으면 커밋할 수 있다', canCommit('fix', 1, false))
  check('공백 메시지는 못 한다', !canCommit('   ', 1, false))
  check('스테이징 0개는 못 한다', !canCommit('fix', 0, false))
  check('진행 중이면 못 한다', !canCommit('fix', 1, true))
  check('수정 지시 머리글', mentionText('src/a.ts') === '@src/a.ts ')
}

console.log(`\n결과: ${pass} 통과, ${fail} 실패`)
if (fail > 0) process.exit(1)
