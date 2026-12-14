// 폰 화면 터치 제스처의 공통 값과 순수 판정 로직.
//   서랍(MobileDrawer), 대화방 뒤로가기(useEdgeBack), 홈 3탭 좌우 스와이프(useHomeTabSwipe),
//   당겨서 새로고침(usePullToRefresh)이 함께 쓴다.
export const EDGE_PX = 24 // 왼쪽 끝 뒤로가기 제스처가 시작되는 폭
export const LOCK_PX = 10 // 이만큼 움직인 뒤에 가로인지 세로인지 정한다
export const FLING_PX_PER_MS = 0.4 // 이보다 빠르게 튕기면 절반을 못 넘어도 그 방향으로 정한다
export const TAB_COMPLETE_RATIO = 0.32 // 홈 탭 전환은 화면 폭의 32%만 넘겨도 바꾼다
export const PULL_THRESHOLD = 56 // 당겨서 새로고침 발동 거리(px)
export const PULL_MAX = 88 // 당겨서 새로고침 최대 표시 거리(px)

// Safari 탭에서는 왼쪽 끝 스와이프가 브라우저 '뒤로 가기'라 홈 화면 앱에서만 켠다.
export const standalone = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true

/** 손가락이 오른쪽으로 dx만큼 움직였을 때의 진행률(0~1). */
export const swipeProgress = (dx: number, width: number) => (width > 0 ? Math.min(1, Math.max(0, dx / width)) : 0)

/** 멈춘 채 손을 떼면 마지막 속도는 낡은 값이라 튕김으로 보지 않는다. */
export const releaseVelocity = (v: number, idleMs: number) => (idleMs > 100 ? 0 : v)

/** 놓았을 때 화면을 넘길지. 빠르게 튕기면 그 방향, 아니면 임계 비율을 넘었는지로 정한다. */
export const shouldComplete = (progress: number, velocity: number, threshold = 0.5) =>
  Math.abs(velocity) > FLING_PX_PER_MS ? velocity > 0 : progress > threshold

/** 고무줄 저항 곡선. 끝을 넘어 당길수록 저항이 커지며 limit에 점근한다. */
export function rubberBand(offset: number, limit: number): number {
  if (offset === 0 || limit <= 0) return 0
  const sign = offset < 0 ? -1 : 1
  const abs = Math.abs(offset)
  return sign * limit * (1 - 1 / (1 + abs / limit))
}

/** 홈 3탭 가로 페이저의 실시간 위치(px)와 하단 탭바 알약 위치(0 ~ tabCount-1). */
export function pagerOffset(tabIdx: number, tabCount: number, dx: number, width: number): { px: number; tabPos: number } {
  if (width <= 0 || tabCount <= 1) return { px: 0, tabPos: 0 }
  const clamped = Math.max(0, Math.min(tabCount - 1, tabIdx))
  const base = -clamped * width
  const atStart = clamped === 0 && dx > 0
  const atEnd = clamped === tabCount - 1 && dx < 0
  const delta = atStart || atEnd ? rubberBand(dx, Math.min(84, width * 0.25)) : Math.max(-width, Math.min(width, dx))
  const px = base + delta
  const tabPos = Math.max(0, Math.min(tabCount - 1, -px / width))
  return { px, tabPos }
}

/** 홈 3탭 가로 스와이프를 놓았을 때 이동할 탭 번호. */
export function nextTabIndex(tabIdx: number, tabCount: number, dx: number, width: number, velocity: number): number {
  if (width <= 0 || tabCount <= 1) return 0
  const clamped = Math.max(0, Math.min(tabCount - 1, tabIdx))
  let step = 0
  if (Math.abs(velocity) > FLING_PX_PER_MS) {
    step = velocity < 0 ? 1 : -1
  } else if (Math.abs(dx) / width > TAB_COMPLETE_RATIO) {
    step = dx < 0 ? 1 : -1
  }
  return Math.max(0, Math.min(tabCount - 1, clamped + step))
}

/** 아래로 당겨서 새로고침할 때 손가락 이동량(dy)을 고무줄 저항 적용 거리로 바꾼다. */
export function pullDistance(dy: number): number {
  if (dy <= 0) return 0
  return rubberBand(dy * 0.55, PULL_MAX)
}

/** 당겨서 새로고침을 실행할 거리인지 판정한다. */
export const shouldTriggerPull = (dist: number) => dist >= PULL_THRESHOLD

/** 입력칸이나 가로 스크롤 영역 안에서 시작한 터치인지 판정해 본래 조작을 빼앗지 않는다. */
export function hasHorizontalScrollAncestor(target: EventTarget | null, stopAt: Element | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('input, textarea, select, [contenteditable="true"]')) return true
  let cur: Element | null = target
  while (cur && cur !== stopAt) {
    if (cur.scrollWidth > cur.clientWidth + 4) {
      const ox = window.getComputedStyle(cur).overflowX
      if (ox === 'auto' || ox === 'scroll') return true
    }
    cur = cur.parentElement
  }
  return false
}
