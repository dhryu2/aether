// 폰 화면 왼쪽 끝 스와이프 제스처의 공통 값과 판정. 서랍(MobileDrawer)과 대화방 뒤로가기(useEdgeBack)가 함께 쓴다.
export const EDGE_PX = 24 // 제스처가 시작될 수 있는 왼쪽 끝 폭
export const LOCK_PX = 10 // 이만큼 움직인 뒤에 가로인지 세로인지 정한다
export const FLING_PX_PER_MS = 0.4 // 이보다 빠르게 튕기면 절반을 못 넘어도 그 방향으로 정한다

// Safari 탭에서는 왼쪽 끝 스와이프가 브라우저 '뒤로 가기'라 홈 화면 앱에서만 켠다.
export const standalone = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true

/** 손가락이 오른쪽으로 dx만큼 움직였을 때의 진행률(0~1). */
export const swipeProgress = (dx: number, width: number) => (width > 0 ? Math.min(1, Math.max(0, dx / width)) : 0)

/** 멈춘 채 손을 떼면 마지막 속도는 낡은 값이라 튕김으로 보지 않는다. */
export const releaseVelocity = (v: number, idleMs: number) => (idleMs > 100 ? 0 : v)

/** 놓았을 때 화면을 넘길지. 빠르게 튕기면 그 방향, 아니면 절반을 넘었는지로 정한다. */
export const shouldComplete = (progress: number, velocity: number) =>
  Math.abs(velocity) > FLING_PX_PER_MS ? velocity > 0 : progress > 0.5
