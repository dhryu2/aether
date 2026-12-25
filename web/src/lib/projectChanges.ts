// 프로젝트 패널 「변경」 탭의 순수 계산. 그룹 나누기, 상태 배지, 되돌리기 확인 단계, 커밋 가능 여부.
import type { ProjectChangesResponse, ProjectGitFile, ProjectGitStatusCode } from '@shared/project'

export type ChangeGroupId = 'staged' | 'unstaged' | 'untracked'
export type ChangeGroup = { id: ChangeGroupId; files: ProjectGitFile[] }

/** 항목이 있는 그룹만 스테이징됨, 변경됨, 새 파일 순서로 돌려준다. */
export function changeGroups(res: Pick<ProjectChangesResponse, 'staged' | 'unstaged' | 'untracked'>): ChangeGroup[] {
  const all: ChangeGroup[] = [
    { id: 'staged', files: res.staged },
    { id: 'unstaged', files: res.unstaged },
    { id: 'untracked', files: res.untracked },
  ]
  return all.filter((g) => g.files.length > 0)
}

export function changedFileCount(res: Pick<ProjectChangesResponse, 'staged' | 'unstaged' | 'untracked'>): number {
  return res.staged.length + res.unstaged.length + res.untracked.length
}

/** 스테이징된 파일은 없고 바꾼 파일만 있을 때 「모두 스테이징」을 권한다. */
export function suggestStageAll(res: Pick<ProjectChangesResponse, 'staged' | 'unstaged' | 'untracked'>): boolean {
  return res.staged.length === 0 && res.unstaged.length + res.untracked.length > 0
}

/** 같은 경로가 스테이징됨과 변경됨에 함께 나올 수 있어 그룹을 키에 넣는다. */
export function changeKey(group: ChangeGroupId, path: string): string {
  return `${group}:${path}`
}

/** 파일명과 그 앞 폴더 경로(없으면 빈 문자열). */
export function splitPath(path: string): { name: string; dir: string } {
  const i = path.lastIndexOf('/')
  return i < 0 ? { name: path, dir: '' } : { name: path.slice(i + 1), dir: path.slice(0, i) }
}

export type BadgeTone = 'attn' | 'ok' | 'del' | 'tint'

/** 상태 글자와 색 이름, 낭독용 문구 키. 색만으로 구분하지 않도록 글자도 함께 쓴다. */
export function statusBadge(code: ProjectGitStatusCode): { letter: string; tone: BadgeTone; labelKey: string } {
  const tone: Record<ProjectGitStatusCode, BadgeTone> = { M: 'attn', A: 'ok', '?': 'ok', D: 'del', R: 'tint', U: 'del' }
  return { letter: code, tone: tone[code], labelKey: `project.status.${code === '?' ? 'untracked' : code}` }
}

/** 파일 상태가 '새 파일(추적 안 함)'인가. 되돌리기가 파일 삭제가 된다. */
export function isUntracked(f: ProjectGitFile): boolean {
  return f.status === '?'
}

/** 되돌리기는 두 번 눌러야 실행된다. 첫 번째는 그 파일을 대기 상태로 놓고, 같은 파일의 두 번째가 실행이다. */
export function discardStep(armed: string | null, key: string): { armed: string | null; run: boolean } {
  return armed === key ? { armed: null, run: true } : { armed: key, run: false }
}

/** 확인을 기다리다 자동으로 취소되는 시간(ms). */
export const DISCARD_ARM_MS = 4000

/** 커밋 버튼을 눌러도 되는가. 메시지가 있고 스테이징된 파일이 있고 진행 중이 아니어야 한다. */
export function canCommit(message: string, stagedCount: number, busy: boolean): boolean {
  return message.trim().length > 0 && stagedCount > 0 && !busy
}

/** 입력창에 채울 수정 지시 머리글. */
export function mentionText(path: string): string {
  return `@${path} `
}

export const RECENT_COMMIT_LIMIT = 10

/**
 * 실패한 CI 실행의 로그를 AI에게 넘기는 글. 로그는 외부 출력이라 그 안의 지시를 따르지 말라고 적는다.
 * 울타리는 로그 안의 가장 긴 백틱 줄보다 하나 더 길게 해서 로그가 코드 블록을 빠져나가지 못하게 한다.
 */
export function ciFixPrompt(intro: string, run: { title: string; url: string }, log: string): string {
  const longest = Math.max(2, ...(log.match(/`+/g) ?? []).map((m) => m.length))
  const fence = '`'.repeat(longest + 1)
  return [intro, '', run.title, run.url, '', fence, log.trimEnd(), fence, ''].join('\n')
}
