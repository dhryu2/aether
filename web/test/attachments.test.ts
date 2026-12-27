/**
 * 글 파일 첨부 규칙 — 형식 정보 없는 .log 분류, UTF-8 해독, NUL·비UTF-8 거절.
 *   실행: npx tsx web/test/attachments.test.ts
 */
import { ACCEPT_ALL, MAX_HEIC_BYTES, MAX_IMAGE_BYTES, MAX_TEXT_BYTES, PASTE_TO_ATTACH_CHARS, byteLength, classify, extOf, fitWithin, formatBytes, highlightLanguage, kindLabel, lineCount, parseFiles, pastedName, pasteDecision, textIconKind } from '../src/lib/attachments'
import { base64ByteLength, clampPanOffset, imageFormatLabel, indexAfterRemove, nextZoomScale, stepGalleryIndex } from '../src/lib/attachmentViewer'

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
check(ko.rejected.length === 0 && ko.parsed[0]?.data === '안녕 세계\n', '한국어 UTF-8 원문 그대로')

const nul = await parseFiles([new File([new Uint8Array([0x61, 0, 0x62])], 'a.txt')])
check(nul.rejected[0]?.reason === 'read' && nul.parsed.length === 0, 'NUL 파일 거절')

const bad = await parseFiles([new File([new Uint8Array([0xff, 0xfe])], 'a.txt')])
check(bad.rejected[0]?.reason === 'read' && bad.parsed.length === 0, '0xff 0xfe 파일 거절')

check(classify(new File(['x'], 'IMG_1.HEIC')) === 'image', '형식 정보 없는 .HEIC는 이미지')
check(classify(new File(['x'], 'photo', { type: 'image/heif' })) === 'image', 'image/heif는 이미지')
check(ACCEPT_ALL.split(',').includes('.heic'), 'ACCEPT_ALL에 .heic')
const mixed = await parseFiles([
  new File(['x'], 'a.mov', { type: 'video/quicktime' }),
  new File([new Uint8Array(MAX_IMAGE_BYTES + 1)], 'big.png', { type: 'image/png' }),
  new File([new Uint8Array(MAX_HEIC_BYTES + 1)], 'big.heic'),
  new File(['ok'], 'b.txt'),
])
check(mixed.parsed.length === 1 && mixed.parsed[0].name === 'b.txt', '되는 파일만 첨부')
check(mixed.rejected.map((r) => `${r.name}:${r.reason}`).join(',') === 'a.mov:type,big.png:size,big.heic:size', '거부 이유를 고른 순서대로 돌려준다')
// 브라우저 밖(시험)에서는 변환할 화면이 없어 실패한다. 실패는 버려지지 않고 read 이유로 돌아와야 한다.
const heicFail = await parseFiles([new File([new Uint8Array([1, 2, 3])], 'c.heic')])
check(heicFail.rejected[0]?.reason === 'read' && heicFail.parsed.length === 0, '변환 실패한 HEIC는 read로 거부')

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

const wide = fitWithin(4000, 3000, 2576)
check(wide?.width === 2576 && wide.height === 1932, '가로로 긴 이미지는 긴 변을 2576으로 줄인다')
check(fitWithin(2576, 100, 2576) === null, '긴 변이 한도 이하면 줄이지 않는다')
const tall = fitWithin(100, 5000, 2576)
check(tall?.height === 2576 && tall.width === 52, '세로로 긴 이미지는 세로를 2576으로 줄인다')

const b64 = (n: number) => Buffer.alloc(n).toString('base64')
check([0, 1, 2, 3, 4, 1000].every((n) => base64ByteLength(b64(n)) === n), 'base64 원본 바이트 수(패딩 0·1·2개)')
check(base64ByteLength('[Aether: 이미지 비영속]') === 0, 'stub의 크기는 0')
check(imageFormatLabel('image/jpeg') === 'JPEG' && imageFormatLabel('image/png') === 'PNG' && imageFormatLabel('image/webp') === 'WEBP' && imageFormatLabel('image/gif') === 'GIF' && imageFormatLabel('image/svg+xml') === 'SVG', '이미지 형식 라벨')
check(stepGalleryIndex(0, -1, 3) === 0 && stepGalleryIndex(0, 1, 3) === 1 && stepGalleryIndex(2, 1, 3) === 2, '이전·다음은 끝에서 멈춘다')
check(indexAfterRemove(0, 0, 1) === null, '마지막 하나를 지우면 null')
check(indexAfterRemove(1, 1, 3) === 1 && indexAfterRemove(2, 2, 3) === 1, '보던 것을 지우면 다음, 끝이면 앞')
check(indexAfterRemove(2, 0, 3) === 1 && indexAfterRemove(0, 2, 3) === 0, '앞을 지우면 당기고 뒤를 지우면 그대로')
check(nextZoomScale(1, 'in') === 1.5 && nextZoomScale(4, 'in') === 4 && nextZoomScale(1, 'out') === 1, '줌 단계의 끝')
check(nextZoomScale(2.5, 'in') === 3 && nextZoomScale(2.5, 'out') === 2, '중간 배율에서는 이웃 단계')
const img = { width: 400, height: 100 }
const view = { width: 400, height: 800 }
const still = clampPanOffset({ x: 50, y: 50 }, 1, img, view)
check(still.x === 0 && still.y === 0, '1배에서는 움직이지 않는다')
const zoomed = clampPanOffset({ x: 999, y: -999 }, 2, img, view)
check(zoomed.x === 200 && zoomed.y === 0, '넘치는 만큼만 움직인다(화면보다 작은 축은 고정)')

console.log(`\n${fail === 0 ? '✅' : '❌'} attachments: ${pass} PASS / ${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
