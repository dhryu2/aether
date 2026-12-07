// 질문지 카드의 전송 줄이 화면에 보이는가 + 카드 요약 — 카드가 적고, 입력창 위 유리 퀵바가 읽는다.
//
// 왜 필요한가: 질문지가 화면보다 길면 카드 아래 전송 줄이 화면 밖으로 밀린다. 그때만 입력창 위에 같은 전송 버튼을 띄운다.
//   카드 쪽 전송 줄이 이미 보이면 버튼이 한 화면에 두 벌 보이므로 퀵바는 숨는다(권한 승인 줄과 같은 규칙).
//
// 전역 store에 넣지 않은 이유: 스크롤할 때마다 바뀌는 값이라 넣으면 store를 읽는 화면 전부가 다시 그려진다.
//   여기서는 이 값을 읽는 곳(퀵바)만 다시 그려진다.
import { useEffect, useSyncExternalStore, type RefObject } from 'react'

/** 퀵바가 그리는 카드 요약. submit은 카드의 최신 답을 그대로 보내는 함수다. */
export interface QnSnapshot {
  done: number
  total: number
  statusText: string
  asIs: boolean
  busy: boolean
  failed: boolean
  submit: () => void
  scrollToCard: () => void
}

const snaps = new Map<string, QnSnapshot>()
// 관찰 결과가 아직 안 온 상태(undefined)에서는 퀵바를 띄우지 않는다 — 카드가 화면에 보일 때 1프레임 번쩍이는 것을 막는다.
const footerVisible = new Map<string, boolean>()
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((l) => l())
}

function subscribe(l: () => void) {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

function sameSnap(a: QnSnapshot, b: QnSnapshot): boolean {
  return a.done === b.done && a.total === b.total && a.statusText === b.statusText && a.asIs === b.asIs && a.busy === b.busy && a.failed === b.failed && a.submit === b.submit && a.scrollToCard === b.scrollToCard
}

/** 스냅샷을 등록하거나 갱신한다. 내용이 같으면 알리지 않는다(다시 그리기를 아낀다). */
export function setQnSnapshot(id: string, snap: QnSnapshot) {
  const prev = snaps.get(id)
  if (prev && sameSnap(prev, snap)) return
  snaps.set(id, snap)
  emit()
}

/** 카드가 사라질 때 스냅샷과 '보임' 표시를 함께 지운다. */
export function clearQnSnapshot(id: string) {
  const had = snaps.delete(id)
  const vis = footerVisible.delete(id)
  if (had || vis) emit()
}

export function setQnFooterVisible(id: string, on: boolean) {
  if (footerVisible.get(id) === on) return
  footerVisible.set(id, on)
  emit()
}

/** 퀵바를 그려야 하는가 — 카드가 등록돼 있고 관찰 결과 전송 줄이 화면 밖(false)으로 확인됐을 때만. */
export function shouldShowQnQuickBar(snap: QnSnapshot | undefined, footerShown: boolean | undefined): boolean {
  return !!snap && footerShown === false
}

/**
 * 전송 줄 관찰의 하단 오프셋(px). 입력창 알약(.composer-box) 높이 + 하단 여백이다.
 * --composer-h는 퀵바 높이까지 포함하므로 쓰면 퀵바가 뜨는 순간 기준선이 올라가 줄이 가려지고 → 퀵바가 사라지고 →
 * 기준선이 내려가 다시 보이는 깜빡임이 생긴다. 알약을 못 찾을 때만 --composer-h로 대신한다.
 */
export function footerBottomOffset(boxHeight: number | null, composerH: number, gap = 14): number {
  return boxHeight != null && boxHeight > 0 ? Math.ceil(boxHeight) + gap : composerH
}

/** 카드 쪽 — 전송 줄(ref)이 화면에 대부분 보이는 동안 이 질문지 id를 '보임'으로 적는다. */
export function useReportQnFooter(id: string, ref: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    const el = ref.current
    if (!active || !el) return
    const pane = el.closest('.session-pane')
    const box = pane?.querySelector('.composer-box')
    const composerH = pane ? parseFloat(getComputedStyle(pane).getPropertyValue('--composer-h')) || 0 : 0
    const bottom = footerBottomOffset(box ? box.getBoundingClientRect().height : null, composerH)
    // 60%: 줄 윗부분만 걸친 상태는 "보인다"고 하기 어렵다.
    const io = new IntersectionObserver(([e]) => setQnFooterVisible(id, e.isIntersecting), { threshold: 0.6, rootMargin: `0px 0px -${bottom}px 0px` })
    io.observe(el)
    return () => {
      io.disconnect()
      if (footerVisible.delete(id)) emit()
    }
  }, [id, ref, active])
}

/** 퀵바 쪽 — 그 질문지의 카드 요약. 없으면 undefined. */
export function useQnSnapshot(id: string): QnSnapshot | undefined {
  return useSyncExternalStore(subscribe, () => snaps.get(id), () => undefined)
}

/** 퀵바 쪽 — 그 질문지의 전송 줄이 지금 보이는가(관찰 전이면 undefined). */
export function useQnFooterVisible(id: string): boolean | undefined {
  return useSyncExternalStore(subscribe, () => footerVisible.get(id), () => undefined)
}

/** 카드로 스크롤하고 초점을 옮긴다(키보드·스크린리더 사용자가 길을 잃지 않게). */
export function scrollToCardEl(card: HTMLElement | null) {
  if (!card) return
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  card.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' })
  if (!card.hasAttribute('tabindex')) card.setAttribute('tabindex', '-1')
  card.focus({ preventScroll: true })
}
