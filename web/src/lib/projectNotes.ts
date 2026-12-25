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

export type DecisionNote = { question: string; answer: string }

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

/** 메모 끝에 결정을 한 줄씩 더한다. 같은 질문과 답이 이미 있으면 건너뛴다. 더할 것이 없으면 받은 글 그대로다. */
export function appendDecisions(markdown: string, items: readonly DecisionNote[], date: string): string {
  const has = new Set(markdown.split('\n').map((l) => l.replace(/^- \d{4}-\d{2}-\d{2} /, '')))
  const lines = items
    .map((d) => `${oneLine(d.question)} → ${oneLine(d.answer)}`)
    .filter((l) => !has.has(l))
    .map((l) => `- ${date} ${l}`)
  if (!lines.length) return markdown
  const base = markdown.trimEnd()
  // 앞 줄이 목록이면 이어 붙이고, 아니면 빈 줄을 둬 새 목록으로 보이게 한다.
  const gap = !base ? '' : /(^|\n)- [^\n]*$/.test(base) ? '\n' : '\n\n'
  return `${base}${gap}${lines.join('\n')}\n`
}

type Appended = { projectKey: string; items: readonly DecisionNote[]; date: string }
const listeners = new Set<(a: Appended) => void>()

/** 메모 탭이 열려 있으면 들고 있던 옛 글로 덮어쓰지 않도록 새 줄을 알린다. */
export function onDecisionsAppended(fn: (a: Appended) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
export const announceDecisions = (a: Appended): void => listeners.forEach((fn) => fn(a))
