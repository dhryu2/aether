// 첨부 보기 창(이미지 라이트박스·PDF 팝업)의 순수 계산. React를 모른다(단위 테스트가 된다).

/** base64 문자열의 원본 바이트 수. 비영속 stub(`[Aether…`)과 빈 문자열은 0. */
export function base64ByteLength(b64: string): number {
  if (!b64 || b64.startsWith('[Aether')) return 0
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.floor((b64.length * 3) / 4) - padding
}

/** `image/jpeg` → `JPEG`, `image/svg+xml` → `SVG`. */
export function imageFormatLabel(mediaType: string): string {
  return mediaType.replace(/^.*\//, '').split('+')[0].toUpperCase()
}

/** 이전·다음. 끝에서는 넘어가지 않는다(순환하지 않는다). */
export function stepGalleryIndex(current: number, delta: -1 | 1, total: number): number {
  return Math.max(0, Math.min(total - 1, current + delta))
}

/** 하나를 지운 뒤 보여 줄 자리. 남는 것이 없으면 null. */
export function indexAfterRemove(current: number, removed: number, prevTotal: number): number | null {
  if (prevTotal <= 1) return null
  return Math.min(removed < current ? current - 1 : current, prevTotal - 2)
}

export const ZOOM_STEPS = [1, 1.5, 2, 3, 4]
export const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1]
export const clampZoom = (s: number): number => Math.max(1, Math.min(MAX_ZOOM, s))

/** 지금 배율에서 다음 단계. 핀치·휠로 만든 중간 값에서도 가장 가까운 윗단계·아랫단계로 간다. */
export function nextZoomScale(current: number, dir: 'in' | 'out'): number {
  const next = dir === 'in' ? ZOOM_STEPS.find((s) => s > current + 0.001) : [...ZOOM_STEPS].reverse().find((s) => s < current - 0.001)
  return next ?? (dir === 'in' ? MAX_ZOOM : 1)
}

export type Size = { width: number; height: number }

/** 이동 거리를 가운데 기준으로 제한한다. 확대한 이미지가 화면보다 큰 만큼만 움직인다. */
export function clampPanOffset(offset: { x: number; y: number }, scale: number, image: Size, viewport: Size): { x: number; y: number } {
  const limit = (value: number, img: number, view: number) => {
    const max = Math.max(0, (img * scale - view) / 2)
    return max === 0 ? 0 : Math.max(-max, Math.min(max, value))
  }
  return { x: limit(offset.x, image.width, viewport.width), y: limit(offset.y, image.height, viewport.height) }
}
