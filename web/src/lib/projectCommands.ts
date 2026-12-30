// 프로젝트 패널 「실행」 탭의 순수 계산: 저장한 명령 편집, 실행 시간 표기, 실패 출력을 AI 요청 글로 바꾸기.
import type { ProjectCommandItem, ProjectCommandRunResult, ProjectCommandStreamEvent } from '@shared/project'

export const MAX_SAVED_COMMANDS = 50
export const MAX_COMMAND_CHARS = 500
export const MAX_NAME_CHARS = 80
const ERROR_TAIL_CHARS = 3000

// ESC [ … 최종문자(색·커서 제어)와 ESC ] … BEL/ST(OSC) 시퀀스
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '')
}

export function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.max(0, Math.round(ms))}ms` : `${(ms / 1000).toFixed(1)}s`
}

export function isCommandSaved(saved: ProjectCommandItem[], command: string): boolean {
  const c = command.trim()
  return saved.some((x) => x.command.trim() === c)
}

function newId(taken: ProjectCommandItem[]): string {
  for (;;) {
    const id = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
    if (!taken.some((x) => x.id === id)) return id
  }
}

/** 이름이나 명령이 비었거나 개행이 있거나, 이미 저장됐거나, 50개가 차면 목록을 그대로 돌려준다. */
export function addSavedCommand(saved: ProjectCommandItem[], name: string, command: string): ProjectCommandItem[] {
  const n = name.trim().slice(0, MAX_NAME_CHARS).trim()
  const c = command.trim()
  if (!n || !c || c.length > MAX_COMMAND_CHARS || /[\r\n]/.test(c)) return saved
  if (saved.length >= MAX_SAVED_COMMANDS || isCommandSaved(saved, c)) return saved
  return [...saved, { id: newId(saved), name: n, command: c }]
}

export function removeSavedCommand(saved: ProjectCommandItem[], id: string): ProjectCommandItem[] {
  return saved.filter((x) => x.id !== id)
}

export const MAX_LIVE_OUTPUT_CHARS = 256 * 1024

export type RunView = {
  running: { command: string; startedAt: number; output: string; truncated: boolean } | null
  result: ProjectCommandRunResult | null
}

/** 실행 출력 사건을 화면 상태에 반영한다. snapshot은 통째로 바꾸므로 다시 붙어도 겹쳐 보이지 않는다. */
export function applyRunEvent(view: RunView, e: ProjectCommandStreamEvent): RunView {
  if (e.type === 'snapshot') return { running: e.running ?? null, result: e.result ?? null }
  if (e.type === 'done') return { running: null, result: e.result }
  if (!view.running) return view
  let output = view.running.output + e.text
  let truncated = view.running.truncated
  // 가득 찬 뒤 청크마다 자르면 복사가 잦아서 4분의 1 넘쳤을 때 한 번에 자른다.
  if (output.length > MAX_LIVE_OUTPUT_CHARS * 1.25) {
    output = output.slice(-MAX_LIVE_OUTPUT_CHARS).replace(/^[\udc00-\udfff]/, '')
    truncated = true
  }
  return { ...view, running: { ...view.running, output, truncated } }
}

/** 실패한 명령의 결과를 AI에게 원인 분석과 수정을 맡기는 글로 만든다. 출력은 색 제어 문자를 빼고 뒤쪽 3,000자만 쓴다. */
export function buildErrorFixPrompt(result: ProjectCommandRunResult, locale: 'ko' | 'en' = 'ko'): string {
  const en = locale === 'en'
  const how = result.timedOut
    ? en ? 'timed out' : '시간 초과로 중단됐어요'
    : en ? `failed with exit code ${result.exitCode ?? 'none'}` : `종료 코드 ${result.exitCode ?? '없음'}로 실패했어요`
  const clean = stripAnsi(result.output).trim()
  const tail = clean.length > ERROR_TAIL_CHARS ? `…\n${clean.slice(-ERROR_TAIL_CHARS)}` : clean
  return [
    en
      ? `I ran the command below in this project and it ${how}. Please analyze the cause and fix it.`
      : `프로젝트에서 아래 명령을 실행했는데 ${how}. 원인을 분석하고 고쳐 주세요.`,
    '',
    en ? 'Command:' : '명령:',
    '```',
    result.command,
    '```',
    '',
    (en ? 'Output' : '출력') + (clean.length > ERROR_TAIL_CHARS || result.truncated ? (en ? ' (tail)' : ' (뒷부분)') : '') + ':',
    '```',
    tail || (en ? '(no output)' : '(출력 없음)'),
    '```',
  ].join('\n')
}
