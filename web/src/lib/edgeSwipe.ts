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

/** 입력칸 안에서 시작한 터치인지 판정한다. */
export function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('input, textarea, select, [contenteditable="true"]')
}

/**
 * 터치 대상 조상 중에 지금 미는 방향(dx)으로 실제로 더 가로 스크롤할 여지가 있는 요소가 있는지 판정한다.
 * overflow-y: auto만 걸린 세로 목록은 CSS 규칙상 overflow-x가 auto로 계산되므로,
 * 단순 overflow-x 값만 보지 않고 실제 스크롤 가능 거리와 방향을 함께 확인한다.
 */
export function canScrollHorizontally(target: EventTarget | null, stopAt: Element | null, dx: number): boolean {
  if (!(target instanceof Element)) return false
  let cur: Element | null = target
  while (cur && cur !== stopAt) {
    const maxLeft = cur.scrollWidth - cur.clientWidth
    if (maxLeft > 4) {
      const ox = window.getComputedStyle(cur).overflowX
      if (ox === 'auto' || ox === 'scroll') {
        if (dx > 0 && cur.scrollLeft > 1) return true
        if (dx < 0 && cur.scrollLeft < maxLeft - 1) return true
      }
    }
    cur = cur.parentElement
  }
  return false
}

/** 폰 바텀 시트를 아래로 끌어 닫는 제스처. 닫힘 임계는 시트 높이의 28%, 최대 160px. */
export const sheetDismissThreshold = (height: number) => Math.min(height * 0.28, 160)

/** 손가락이 아래로 dy만큼 움직였을 때 시트 닫힘 진행률(0~1). 스크림과 뒤 화면 복원에 쓴다. */
export const sheetDismissProgress = (dy: number, height: number) =>
  height > 0 ? Math.min(1, Math.max(0, dy / height)) : 0

/** 놓았을 때 시트를 닫을지. 아래로 빠르게 튕기거나 임계를 넘으면 닫는다. 위로 끌었거나 위로 빠르게 튕기면 닫지 않는다. */
export function shouldDismissSheet(dy: number, velocity: number, height: number): boolean {
  if (dy <= 0 || velocity < -FLING_PX_PER_MS) return false
  return velocity > FLING_PX_PER_MS || dy > sheetDismissThreshold(height)
}

/** 시트의 실제 이동량. 위로 끌면 고무줄 저항을 건다. */
export const sheetDragOffset = (dy: number) => (dy < 0 ? rubberBand(dy, 24) : dy)

/**
 * 터치 대상부터 시트 카드까지 올라가며 세로로 스크롤된 칸이 하나도 없을 때만 true.
 * 목록이 맨 위가 아닌데 시트가 끌려 내려오면 스크롤과 충돌한다.
 */
export function canSheetDragFrom(target: EventTarget | null, card: Element | null): boolean {
  if (!(target instanceof Element)) return false
  let cur: Element | null = target
  while (cur) {
    if (cur.scrollHeight - cur.clientHeight > 1 && cur.scrollTop > 1) {
      const oy = window.getComputedStyle(cur).overflowY
      if (oy === 'auto' || oy === 'scroll') return false
    }
    if (cur === card) break
    cur = cur.parentElement
  }
  return true
}
