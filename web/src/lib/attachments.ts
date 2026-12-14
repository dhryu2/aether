// 파일 첨부 규칙 — 컴포저에서 떼어낸 순수 로직(React 비의존, 그래서 단위 테스트가 된다).
// 제약은 백엔드(routes/sessions.ts)와 정합. 이미지(vision)·PDF(document)·텍스트/코드(texts로 보내면 서버가 모델 입력에 붙인다).

export const ACCEPT_IMAGE = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
// 아이폰 사진(HEIC/HEIF)은 모델 API가 받지 않아 첨부할 때 JPEG로 바꾼다. Chrome은 형식 정보를 비워 주기도 해 확장자로도 본다.
const HEIC_TYPES = ['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence']
const HEIC_EXT = /\.(heic|heif)$/i
// 텍스트/코드: mime이 비어있는 코드파일이 많아 확장자로도 허용.
const TEXT_EXTS = ['txt', 'md', 'markdown', 'json', 'jsonc', 'jsonl', 'ndjson', 'yaml', 'yml', 'toml', 'ini', 'conf', 'csv', 'tsv', 'log', 'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'php', 'swift', 'scala', 'sh', 'bash', 'zsh', 'sql', 'html', 'htm', 'css', 'scss', 'less', 'xml', 'svg', 'vue', 'svelte', 'astro', 'env', 'gitignore', 'dockerfile', 'makefile']
export const TEXT_EXT = new RegExp(`\\.(${TEXT_EXTS.join('|')})$`, 'i')
export const ACCEPT_ALL = [...ACCEPT_IMAGE, ...HEIC_TYPES, '.heic', '.heif', 'application/pdf', 'text/*', ...TEXT_EXTS.map((e) => `.${e}`)].join(',')
export const MAX_ATTACH = 20
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024 // 이미지 개당 5MB
export const MAX_PDF_BYTES = 10 * 1024 * 1024 // PDF 개당 10MB
export const MAX_TEXT_BYTES = 256 * 1024 // 텍스트/코드는 프롬프트에 붙으므로 작게(256KB)
export const MAX_HEIC_BYTES = 30 * 1024 * 1024 // 변환 전 원본 한도. 변환 후에는 긴 변을 줄여 이미지 한도 안에 든다.
/** 이미지를 보내기 전 줄이는 긴 변의 최대 픽셀. 모든 provider에 같은 값이다. */
export const IMAGE_MAX_EDGE = 2576
/** 이 글자 수 이상 붙여넣으면 입력칸에 넣지 않고 글자 파일 첨부로 바꾼다. */
export const PASTE_TO_ATTACH_CHARS = 5000

export type AttachKind = 'image' | 'pdf' | 'text'
/** 첨부하지 못한 이유. type=지원하지 않는 형식, size=크기 한도 초과, read=파일을 읽거나 변환하지 못함. */
export type RejectReason = 'type' | 'size' | 'read'
export type Rejected = { name: string; reason: RejectReason }
/** 읽거나 변환하는 중인 파일의 자리. image=썸네일 자리로 그린다, heic=JPEG로 바꾸는 중. */
export type PendingAttach = { id: number; name: string; image: boolean; heic: boolean }
// 통합 첨부: image/pdf는 data=base64, text는 data=원문 텍스트. url=이미지 미리보기용.
//   ref가 있으면 서버에 이미 저장된 첨부(되돌리기로 되살린 것)라 data는 ''이고 보낼 때 ref만 싣는다.
export type Attachment = { kind: AttachKind; name: string; media_type: string; data: string; url?: string; pasted?: true; ref?: string }

export function isHeic(file: File): boolean {
  return HEIC_TYPES.includes(file.type) || HEIC_EXT.test(file.name)
}

export function classify(file: File): AttachKind | null {
  if (ACCEPT_IMAGE.includes(file.type) || isHeic(file)) return 'image'
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'pdf'
  if (file.type.startsWith('text/') || file.type === 'application/json' || TEXT_EXT.test(file.name)) return 'text'
  return null
}

export function maxBytesFor(kind: AttachKind, file?: File): number {
  if (file && isHeic(file)) return MAX_HEIC_BYTES
  return kind === 'image' ? MAX_IMAGE_BYTES : kind === 'pdf' ? MAX_PDF_BYTES : MAX_TEXT_BYTES
}

// File → Attachment. text는 readAsText(원문), image/pdf는 base64(prefix 분리). 실패·미지원이면 null.
export async function fileToAttachment(file: File): Promise<Attachment | null> {
  const kind = classify(file)
  if (!kind) return null
  if (kind === 'text') {
    try {
      // UTF-8이 아니거나 NUL이 든 파일은 바이너리로 보고 거절한다(깨진 글자를 프롬프트에 넣지 않는다).
      const data = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (data.includes('\u0000')) return null
      return { kind, name: file.name, media_type: 'text/plain', data }
    } catch {
      // 읽지 못하거나 UTF-8로 해독되지 않으면 첨부에서 제외한다.
      return null
    }
  }
  let src: Blob = file
  if (isHeic(file)) {
    try { src = await heicToJpeg(file) } catch { return null }
  } else if (kind === 'image') {
    src = await shrinkImage(file)
  }
  const dataUrl: string = await new Promise((res) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result))
    r.onerror = () => res('')
    r.readAsDataURL(src)
  })
  const m = /^data:([^;]+);base64,(.*)$/.exec(dataUrl)
  if (!m) return null
  const media_type = kind === 'pdf' ? 'application/pdf' : m[1]
  return { kind, name: file.name, media_type, data: m[2], url: kind === 'image' ? dataUrl : undefined }
}

// HEIC → JPEG. 변환 코드가 3MB라 처음 HEIC를 첨부할 때만 불러온다.
//   csp 판은 eval·WebAssembly 없이 돈다(서버 보안 정책이 둘 다 막는다). 작업 스레드는 blob: 주소로 뜬다.
async function heicToJpeg(file: File): Promise<Blob> {
  const { heicTo } = await import('heic-to/csp')
  const bitmap = await heicTo({ blob: file, type: 'bitmap' })
  const jpeg = await drawScaled(bitmap, fitWithin(bitmap.width, bitmap.height, IMAGE_MAX_EDGE) ?? { width: bitmap.width, height: bitmap.height }, 'image/jpeg')
  if (!jpeg) throw new Error('JPEG 변환 실패')
  return jpeg
}

/** 긴 변이 max 이하면 null(줄일 필요 없음), 아니면 비율을 지킨 줄인 크기. */
export function fitWithin(w: number, h: number, max: number): { width: number; height: number } | null {
  const long = Math.max(w, h)
  if (long <= max) return null
  const scale = max / long
  return { width: Math.round(w * scale), height: Math.round(h * scale) }
}

// 비트맵을 size로 그려 type으로 인코딩한다. 그린 뒤 비트맵은 닫는다.
async function drawScaled(bitmap: ImageBitmap, size: { width: number; height: number }, type: string): Promise<Blob | null> {
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, size.width, size.height)
  bitmap.close()
  return new Promise<Blob | null>((res) => canvas.toBlob(res, type, 0.9))
}

// 큰 이미지는 긴 변을 줄여 보낸다. GIF(애니메이션)·작은 이미지·줄이지 못한 경우·줄여도 안 작아진 경우는 원본이다.
async function shrinkImage(file: File): Promise<Blob> {
  if (file.type === 'image/gif' || typeof createImageBitmap !== 'function') return file
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const size = fitWithin(bitmap.width, bitmap.height, IMAGE_MAX_EDGE)
    if (!size) {
      bitmap.close()
      return file
    }
    const blob = await drawScaled(bitmap, size, file.type)
    return blob && blob.size < file.size ? blob : file
  } catch {
    return file
  }
}

// 고른 파일들을 종류·크기로 거른 뒤 Attachment로 변환. 붙여넣기·드롭·파일선택 공용.
//   rejected = 버려진 파일과 그 이유(안내 문구용). 고른 순서를 지킨다.
export async function parseFiles(files: File[]): Promise<{ parsed: Attachment[]; rejected: Rejected[] }> {
  return splitParsed(await Promise.all(files.map(parseFile)))
}

// 파일 하나를 종류·크기로 거른 뒤 Attachment로 바꾼다. 못 쓰면 이유를 돌려준다.
export async function parseFile(f: File): Promise<Attachment | Rejected> {
  const kind = classify(f)
  if (!kind) return { name: f.name, reason: 'type' }
  if (f.size > maxBytesFor(kind, f)) return { name: f.name, reason: 'size' }
  return (await fileToAttachment(f)) ?? { name: f.name, reason: 'read' }
}

// 파일별 결과를 첨부와 거부로 나눈다. 순서를 지킨다.
export function splitParsed(results: (Attachment | Rejected)[]): { parsed: Attachment[]; rejected: Rejected[] } {
  const parsed: Attachment[] = []
  const rejected: Rejected[] = []
  for (const r of results) {
    if ('reason' in r) rejected.push(r)
    else parsed.push(r)
  }
  return { parsed, rejected }
}

// ── 글자 파일 칩에 쓰는 표시 규칙 ──
export type TextIconKind = 'sheet' | 'json' | 'code' | 'text'
const SHEET_EXTS = new Set(['csv', 'tsv'])
const JSON_EXTS = new Set(['json', 'jsonc', 'jsonl', 'ndjson', 'yaml', 'yml', 'toml'])
const CODE_EXTS = new Set(['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'php', 'swift', 'scala', 'sh', 'bash', 'zsh', 'sql', 'html', 'htm', 'css', 'scss', 'less', 'xml', 'svg', 'vue', 'svelte', 'astro'])

/** 소문자 확장자. 점이 없거나 이름이 점으로만 시작하면(.env 같은 것) 빈 문자열이다. */
export function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function textIconKind(name: string): TextIconKind {
  const ext = extOf(name)
  if (SHEET_EXTS.has(ext)) return 'sheet'
  if (JSON_EXTS.has(ext)) return 'json'
  if (CODE_EXTS.has(ext)) return 'code'
  return 'text'
}

/** 종류 라벨 — 확장자 대문자. 없으면 빈 문자열(호출하는 쪽이 '텍스트' 문구로 바꾼다). */
export function kindLabel(name: string): string {
  return extOf(name).toUpperCase()
}

/** 줄 수. 끝의 줄바꿈 하나는 새 줄로 세지 않는다. 빈 글은 0. */
export function lineCount(data: string): number {
  if (!data) return 0
  const n = data.split('\n').length
  return data.endsWith('\n') ? n - 1 : n
}

/** UTF-8 바이트 수. */
export function byteLength(data: string): number {
  return new TextEncoder().encode(data).length
}

/** 1.0KB 같은 짧은 크기 표기. 1KB 미만은 바이트로 적는다. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n}B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`
  return `${(n / 1024 / 1024).toFixed(1)}MB`
}

/** 코드 보기 창에서 색을 입힐 언어. 이 글자 수를 넘으면 색 입히기를 끈다(폰에서 느려진다). */
export const HIGHLIGHT_MAX = 100_000
export function highlightLanguage(name: string, data: string): string {
  return data.length > HIGHLIGHT_MAX ? '' : extOf(name)
}

/** 붙여넣은 글자 파일 이름. 첫 번째는 base 그대로, 두 번째부터 확장자 앞에 번호를 붙인다. */
export function pastedName(base: string, n: number): string {
  if (n <= 1) return base
  const dot = base.lastIndexOf('.')
  return dot > 0 ? `${base.slice(0, dot)} ${n}${base.slice(dot)}` : `${base} ${n}`
}

/** 붙여넣기 처리 방식. files=클립보드 파일을 첨부, attach=긴 글을 글자 파일로 첨부, tooLarge=첨부 한도 초과라 안내만, inline=기본 붙여넣기. */
export function pasteDecision(text: string, hasFiles: boolean): 'files' | 'attach' | 'tooLarge' | 'inline' {
  if (hasFiles) return 'files'
  if (text.length < PASTE_TO_ATTACH_CHARS) return 'inline'
  return byteLength(text) > MAX_TEXT_BYTES ? 'tooLarge' : 'attach'
}
