// 고위험 작업 전 비밀번호 재확인. api.ts가 403 reauth_required를 받으면 여기서 창을 띄우고 결과를 기다린다.
//   동시에 여러 요청이 막혀도 창은 하나이고 같은 결과를 나눠 쓴다.

type Handler = () => Promise<boolean>

let handler: Handler | null = null
let pending: Promise<boolean> | null = null

/** 재확인 창을 띄우는 함수를 등록한다(성공 true, 취소 false). 없으면 재확인 없이 원래 오류를 낸다. */
export function setReauthHandler(fn: Handler | null): void {
  handler = fn
}

export function requestReauth(): Promise<boolean> {
  if (!handler) return Promise.resolve(false)
  pending ??= handler().catch(() => false).finally(() => { pending = null })
  return pending
}

// 재확인 창의 열림 상태. 창 컴포넌트가 구독하고, 전역 단축키는 isReauthOpen으로 Esc를 양보한다.
let settle: ((ok: boolean) => void) | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

export const isReauthOpen = (): boolean => settle !== null
export function subscribeReauth(l: () => void): () => void {
  listeners.add(l)
  return () => { listeners.delete(l) }
}
/** 창을 닫으며 요청한 쪽에 결과를 알린다. */
export function resolveReauth(ok: boolean): void {
  const s = settle
  settle = null
  emit()
  s?.(ok)
}

setReauthHandler(() => new Promise<boolean>((resolve) => {
  settle = resolve
  emit()
}))
