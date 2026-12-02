/**
 * 글 파일 첨부 규칙 — 형식 정보 없는 .log 분류, UTF-8 해독, NUL·비UTF-8 거절.
 *   실행: npx tsx web/test/attachments.test.ts
 */
import { ACCEPT_ALL, MAX_TEXT_BYTES, PASTE_TO_ATTACH_CHARS, byteLength, classify, extOf, formatBytes, highlightLanguage, kindLabel, lineCount, parseFiles, pastedName, pasteDecision, textIconKind } from '../src/lib/attachments'

let pass = 0
let fail = 0
function check(cond: boolean, name: string) {
  console.log(`  ${cond ? '✅' : '❌'} ${name}`)
  if (cond) pass++; else fail++
}

check(classify(new File(['x'], 'a.log')) === 'text', '형식 정보 없는 a.log는 글')
check(classify(new File(['x'], 'a.jsonl')) === 'text', 'jsonl은 글')
check(ACCEPT_ALL.split(',').includes('.log'), 'ACCEPT_ALL에 .log')

const ko = await parseFiles([new File(['안녕 세계\n'], 'a.txt')])
check(!ko.rejected && ko.parsed[0]?.data === '안녕 세계\n', '한국어 UTF-8 원문 그대로')

const nul = await parseFiles([new File([new Uint8Array([0x61, 0, 0x62])], 'a.txt')])
check(nul.rejected && nul.parsed.length === 0, 'NUL 파일 거절')

const bad = await parseFiles([new File([new Uint8Array([0xff, 0xfe])], 'a.txt')])
check(bad.rejected && bad.parsed.length === 0, '0xff 0xfe 파일 거절')

check(textIconKind('a.csv') === 'sheet' && textIconKind('a.TSV') === 'sheet', 'csv·tsv는 표 아이콘')
check(textIconKind('a.json') === 'json' && textIconKind('a.yaml') === 'json' && textIconKind('a.toml') === 'json', 'json·yaml·toml은 구조 아이콘')
check(textIconKind('a.ts') === 'code' && textIconKind('a.py') === 'code', '코드 확장자는 코드 아이콘')
check(textIconKind('a.md') === 'text' && textIconKind('README') === 'text' && textIconKind('.env') === 'text', '그 외는 글 아이콘')
check(extOf('.env') === '' && extOf('a.tar.GZ') === 'gz', '확장자 추출')
check(kindLabel('a.csv') === 'CSV' && kindLabel('notes') === '', '종류 라벨은 대문자 확장자, 없으면 빈 문자열')
check(lineCount('') === 0 && lineCount('a') === 1 && lineCount('a\nb') === 2 && lineCount('a\nb\n') === 2, '줄 수는 끝 줄바꿈을 세지 않는다')
check(byteLength('가') === 3, '바이트는 UTF-8 기준')
check(formatBytes(500) === '500B' && formatBytes(3174) === '3.1KB' && formatBytes(2 * 1024 * 1024) === '2.0MB', '크기 표기')
check(highlightLanguage('a.ts', 'x') === 'ts' && highlightLanguage('a.ts', 'x'.repeat(100_001)) === '', '10만 자 넘으면 색 입히기를 끈다')
check(pastedName('Pasted text.txt', 1) === 'Pasted text.txt' && pastedName('Pasted text.txt', 2) === 'Pasted text 2.txt' && pastedName('붙여넣은', 3) === '붙여넣은 3', '붙여넣기 이름 번호')
check(pasteDecision('x'.repeat(PASTE_TO_ATTACH_CHARS - 1), false) === 'inline', '5000자 미만은 그대로 붙여넣기')
check(pasteDecision('x'.repeat(PASTE_TO_ATTACH_CHARS), false) === 'attach', '5000자 이상은 첨부')
check(pasteDecision('x', true) === 'files', '파일이 있으면 파일 첨부')
check(pasteDecision('가'.repeat(MAX_TEXT_BYTES / 3 + 1), false) === 'tooLarge', '256KB 넘으면 첨부하지 않고 안내')

console.log(`\n${fail === 0 ? '✅' : '❌'} attachments: ${pass} PASS / ${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
