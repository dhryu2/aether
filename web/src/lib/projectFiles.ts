// 프로젝트 패널 「파일」 탭의 순수 계산. React에 기대지 않는다.
import type { ProjectChangesResponse } from '@shared/project'

type ChangeLists = Pick<ProjectChangesResponse, 'staged' | 'unstaged' | 'untracked' | 'sessionFiles'>

/** 변경됐거나 이 세션이 고친 파일의 경로 모음. */
export function modifiedFileSet(res: ChangeLists | null | undefined): Set<string> {
  const set = new Set<string>()
  if (!res) return set
  for (const f of [...res.staged, ...res.unstaged, ...res.untracked, ...res.sessionFiles]) set.add(f.path)
  return set
}

/** 고친 파일을 품은 모든 상위 폴더 경로(루트는 빈 문자열이라 넣지 않는다). */
export function modifiedDirSet(files: ReadonlySet<string>): Set<string> {
  const set = new Set<string>()
  for (const p of files) {
    for (let i = p.indexOf('/'); i >= 0; i = p.indexOf('/', i + 1)) set.add(p.slice(0, i))
  }
  return set
}

/** 1024 단위 크기 표기. 1.0이면 소수점을 뺀다. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return ''
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB']
  let v = n
  let u = -1
  do { v /= 1024; u++ } while (v >= 1024 && u < units.length - 1)
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} ${units[u]}`
}

/** 입력창에 쓰던 글 뒤에 토큰을 공백 하나로 이어 붙인다. 쓰던 글이 비어 있으면 토큰만 돌려준다. */
export function appendMention(current: string, token: string): string {
  const base = current.replace(/\s+$/, '')
  // 여러 줄 글은 쓰던 글과 한 줄에 붙이지 않는다.
  return base ? `${base}${token.includes('\n') ? '\n\n' : ' '}${token}` : token
}

export const HIGHLIGHT_MAX = 100_000 // 이보다 길면 색 입히기를 끈다(폰에서 느려진다)

/** 코드 상자에 줄 언어 이름. 확장자가 없거나 글이 너무 길면 빈 문자열이다. */
export function codeLanguage(path: string, length: number): string {
  const dot = path.lastIndexOf('.')
  return length > HIGHLIGHT_MAX || dot <= path.lastIndexOf('/') + 1 ? '' : path.slice(dot + 1).toLowerCase()
}
