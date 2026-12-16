/**
 * 프로젝트 패널 「메모」 탭의 순수 계산 시험.
 *   실행: npx tsx web/test/projectNotes.test.ts
 */
import type { ProjectTodoItem } from '../../shared/project'
import { addTodo, clearDoneTodos, defaultProjectTab, MAX_TODOS, removeTodo, toggleTodo } from '../src/lib/projectNotes'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) pass++
  else fail++
  console.log(`${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
}
function tab(isGit: boolean, isHome: boolean, files: number) {
  return defaultProjectTab({ isGit, isHome, sessionFiles: Array.from({ length: files }, (_, i) => ({ path: `f${i}`, seq: i })) })
}

check('git 폴더 → changes', tab(true, false, 0) === 'changes')
check('비-git + 수정 파일 없음 → files', tab(false, false, 0) === 'files')
check('비-git + 수정 파일 있음 → changes', tab(false, false, 2) === 'changes')
check('홈 폴더 → notes', tab(false, true, 0) === 'notes')
check('홈 폴더는 git이어도 notes', tab(true, true, 3) === 'notes')

{
  let todos: ProjectTodoItem[] = []
  todos = addTodo(todos, '  첫 일  ')
  todos = addTodo(todos, '둘째')
  check('추가: 공백을 떼고 순서대로', todos.map((x) => x.text).join('|') === '첫 일|둘째' && todos.every((x) => !x.done))
  check('id는 서로 다르다', new Set(todos.map((x) => x.id)).size === 2)
  check('빈 글은 무시', addTodo(todos, '   ') === todos)
  check('500자 초과는 자른다', addTodo([], 'a'.repeat(600))[0].text.length === 500)
  const id = todos[0].id
  const toggled = toggleTodo(todos, id)
  check('토글', toggled[0].done && !toggled[1].done && !todos[0].done)
  check('완료 항목만 지운다', clearDoneTodos(toggled).length === 1 && clearDoneTodos(toggled)[0].text === '둘째')
  check('삭제', removeTodo(todos, id).length === 1 && removeTodo(todos, 'none').length === 2)
  let full: ProjectTodoItem[] = []
  for (let i = 0; i < MAX_TODOS + 5; i++) full = addTodo(full, `일 ${i}`)
  check('200개에서 멈춘다', full.length === MAX_TODOS && addTodo(full, '또') === full)
}

console.log(`\n${pass} 통과, ${fail} 실패`)
if (fail) process.exit(1)
