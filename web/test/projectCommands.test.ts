/**
 * 프로젝트 패널 「실행」 탭의 순수 계산 시험.
 *   실행: npx tsx web/test/projectCommands.test.ts
 */
import type { ProjectCommandRunResult } from '../../shared/project'
import { addSavedCommand, applyRunEvent, MAX_LIVE_OUTPUT_CHARS, buildErrorFixPrompt, formatDuration, isCommandSaved, removeSavedCommand, stripAnsi } from '../src/lib/projectCommands'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) pass++
  else fail++
  console.log(`${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
}
function result(over: Partial<ProjectCommandRunResult>): ProjectCommandRunResult {
  return { command: 'npm test', exitCode: 1, timedOut: false, cancelled: false, output: '', truncated: false, durationMs: 10, ...over }
}

check('ANSI 색 제거', stripAnsi('\u001b[31mfail\u001b[0m ok') === 'fail ok')
check('ANSI 커서·OSC 제거', stripAnsi('\u001b[2K\u001b]0;title\u0007x') === 'x')
check('formatDuration ms', formatDuration(420) === '420ms')
check('formatDuration s', formatDuration(2340) === '2.3s')

{
  const a = addSavedCommand([], ' 시험 ', ' npm test ')
  check('추가는 공백을 뗀다', a.length === 1 && a[0].name === '시험' && a[0].command === 'npm test')
  check('isCommandSaved', isCommandSaved(a, 'npm test') && !isCommandSaved(a, 'npm run x'))
  check('같은 명령은 중복 저장 안 함', addSavedCommand(a, '또', 'npm test') === a)
  check('빈 이름·빈 명령·개행 무시', addSavedCommand(a, '', 'x') === a && addSavedCommand(a, 'n', '  ') === a && addSavedCommand(a, 'n', 'a\nb') === a)
  check('삭제', removeSavedCommand(a, a[0].id).length === 0 && removeSavedCommand(a, 'none').length === 1)
  let full = a
  for (let i = 0; i < 60; i++) full = addSavedCommand(full, `n${i}`, `cmd ${i}`)
  check('50개에서 멈춘다', full.length === 50)
}

{
  const p = buildErrorFixPrompt(result({ exitCode: 2, output: '\u001b[31merror\u001b[0m boom' }))
  check('프롬프트에 명령·코드·정리된 출력', p.includes('npm test') && p.includes('종료 코드 2') && p.includes('error boom') && !p.includes('\u001b'))
  const long = buildErrorFixPrompt(result({ output: 'A'.repeat(5000) + 'END' }))
  check('출력은 꼬리 3,000자만', long.includes('END') && (long.match(/A/g) ?? []).length <= 3000)
  check('시간 초과 문구', buildErrorFixPrompt(result({ exitCode: null, timedOut: true })).includes('시간 초과'))
  const en = buildErrorFixPrompt(result({ exitCode: 2, output: '', truncated: true }), 'en')
  check('영어 프롬프트', en.includes('failed with exit code 2') && en.includes('Command:') && en.includes('Output (tail):') && en.includes('(no output)') && !/[가-힣]/.test(en), en)
  check('영어 시간 초과 문구', buildErrorFixPrompt(result({ exitCode: null, timedOut: true }), 'en').includes('timed out'))
}

{
  const idle = { running: null, result: null }
  const snap = { type: 'snapshot' as const, running: { command: 'x', startedAt: 1, output: 'a', truncated: false } }
  const a = applyRunEvent(applyRunEvent(idle, snap), { type: 'chunk', text: 'b' })
  check('청크는 이어 붙는다', a.running?.output === 'ab')
  check('다시 온 snapshot은 통째로 바꾼다', applyRunEvent(a, snap).running?.output === 'a')
  const big = applyRunEvent(a, { type: 'chunk', text: 'z'.repeat(MAX_LIVE_OUTPUT_CHARS * 2) })
  check('화면 출력도 상한', big.running?.output.length === MAX_LIVE_OUTPUT_CHARS && big.running.truncated)
  const done = applyRunEvent(a, { type: 'done', result: result({}) })
  check('done은 결과로 바꾼다', done.running === null && done.result?.exitCode === 1)
}

console.log(`\n${pass} 통과, ${fail} 실패`)
if (fail) process.exit(1)
