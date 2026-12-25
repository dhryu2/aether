/**
 * diff 줄 지적 모으기 — 여러 파일의 줄에 단 코멘트를 자리(scope)마다 모아 두었다가 입력창 글 하나로 만든다.
 * 프로젝트 패널의 「변경」과 턴 영수증이 함께 쓴다. 접거나 스크롤해 화면에서 사라져도 남도록 컴포넌트 밖에 둔다.
 * shortcut: 새로고침하면 사라진다. 오래 모아 두는 쓰임이 생기면 입력창 초안처럼 저장한다.
 */
export type DiffSide = 'add' | 'del' | 'ctx'

/** 지적을 단 줄. 같은 파일에 diff가 여러 개면 part로 가른다(스테이징 여부, 몇 번째 수정). */
export type DiffLine = {
  path: string
  part: string
  side: DiffSide
  /** 줄 번호. 지운 줄은 고치기 전, 나머지는 고친 뒤의 번호다. 조각만 있는 기록이면 모른다. */
  line: number | null
  /** diff 안에서 몇 번째 줄인가. 줄 번호를 모를 때 같은 글의 줄을 가른다. */
  row: number
  code: string
}
export type DiffComment = DiffLine & { id: number; text: string }

const NONE: readonly DiffComment[] = []
const CODE_MAX = 200

const scopes = new Map<string, readonly DiffComment[]>()
const listeners = new Set<() => void>()
let nextId = 1

export function subscribeDiffComments(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** 바뀌지 않았으면 같은 배열을 돌려준다. */
export const diffComments = (scope: string): readonly DiffComment[] => scopes.get(scope) ?? NONE

function put(scope: string, next: readonly DiffComment[]) {
  if (next.length) scopes.set(scope, next)
  else scopes.delete(scope)
  listeners.forEach((fn) => fn())
}

/** 다시 읽은 diff에서도 같은 줄인지. 줄 번호가 있으면 번호로, 없으면 순서로 본다. */
export function sameLine(a: DiffLine, b: DiffLine): boolean {
  return a.path === b.path && a.part === b.part && a.side === b.side && a.code === b.code && a.line === b.line && (a.line !== null || a.row === b.row)
}

/** 줄 하나에 지적 하나. 이미 있으면 글을 바꾸고, 빈 글이면 지운다. */
export function saveDiffComment(scope: string, at: DiffLine, text: string): void {
  const list = diffComments(scope)
  const old = list.find((c) => sameLine(c, at))
  const clean = text.trim()
  if (!clean) return old && put(scope, list.filter((c) => c !== old))
  if (old?.text === clean) return
  put(scope, old ? list.map((c) => (c === old ? { ...c, text: clean } : c)) : [...list, { ...at, id: nextId++, text: clean }])
}

export function removeDiffComment(scope: string, id: number): void {
  put(scope, diffComments(scope).filter((c) => c.id !== id))
}

export const clearDiffComments = (scope: string): void => put(scope, NONE)

const MARK: Record<DiffSide, string> = { add: '+', del: '-', ctx: ' ' }

/**
 * 입력창에 넣을 글. 파일은 처음 지적한 순서로, 한 파일 안에서는 줄 순서로 적는다.
 * 코드 줄은 앞뒤에 기호를 둘러싸지 않는다. 코드에 든 따옴표나 백틱과 섞이지 않게 한다.
 */
export function formatDiffComments(list: readonly DiffComment[], t: (key: string, params?: Record<string, string | number>) => string): string {
  const files = [...new Set(list.map((c) => c.path))]
  const sorted = files.flatMap((p) => list.filter((c) => c.path === p).sort((a, b) => a.part.localeCompare(b.part) || (a.line ?? a.row) - (b.line ?? b.row)))
  const items = sorted.map((c, i) => {
    const code = c.code.trim()
    return [
      `${i + 1}. ${c.path}${c.line === null ? '' : `:${c.line}`}${c.side === 'del' ? ` (${t('stream.diffComment.deletedLine')})` : ''}`,
      ...(code ? [`   ${MARK[c.side]} ${code.length > CODE_MAX ? `${code.slice(0, CODE_MAX)}…` : code}`] : []),
      `   ${t('stream.diffComment.promptLabel')}: ${c.text.replace(/\n/g, '\n   ')}`,
    ].join('\n')
  })
  return `${t('stream.diffComment.promptHead')}\n\n${items.join('\n\n')}`
}
