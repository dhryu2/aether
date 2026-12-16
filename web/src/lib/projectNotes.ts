// 프로젝트 패널 「메모」 탭의 순수 계산: 처음 보여 줄 탭 고르기와 체크리스트 편집.
import type { ProjectChangesResponse, ProjectTodoItem } from '@shared/project'
import type { BrainTab } from './brain'

export const MAX_TODOS = 200
export const MAX_TODO_TEXT = 500

/**
 * 패널을 처음 열 때 보여 줄 탭. 홈 폴더는 코드 프로젝트가 아니므로 메모,
 * Git이 없고 세션이 고친 파일도 없으면 파일 탐색, 나머지는 변경 탭이다.
 */
export function defaultProjectTab(data: Pick<ProjectChangesResponse, 'isGit' | 'isHome' | 'sessionFiles'>): BrainTab {
  if (data.isHome) return 'notes'
  if (!data.isGit && data.sessionFiles.length === 0) return 'files'
  return 'changes'
}

function newId(taken: ProjectTodoItem[]): string {
  for (;;) {
    const id = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
    if (!taken.some((x) => x.id === id)) return id
  }
}

/** 빈 글이거나 200개가 차면 목록을 그대로 돌려준다. 글은 앞뒤 공백을 떼고 500자로 자른다. */
export function addTodo(todos: ProjectTodoItem[], text: string): ProjectTodoItem[] {
  const clean = text.trim().slice(0, MAX_TODO_TEXT).trim()
  if (!clean || todos.length >= MAX_TODOS) return todos
  return [...todos, { id: newId(todos), text: clean, done: false }]
}

export function toggleTodo(todos: ProjectTodoItem[], id: string): ProjectTodoItem[] {
  return todos.map((x) => (x.id === id ? { ...x, done: !x.done } : x))
}

export function removeTodo(todos: ProjectTodoItem[], id: string): ProjectTodoItem[] {
  return todos.filter((x) => x.id !== id)
}

export function clearDoneTodos(todos: ProjectTodoItem[]): ProjectTodoItem[] {
  return todos.filter((x) => !x.done)
}
