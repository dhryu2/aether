// 열린 모달 스택. 시트가 겹칠 때 뒤 화면·아래 시트가 물러나는 깊이감과 "맨 위 모달만 제스처를 받는다"는 판정에 쓴다.
//   focusTrap.ts의 스택과는 따로 둔다. 여기는 시각 상태(깊이)만 안다.
export type StackEntry = { readonly id: string; readonly isPhoneSheet: boolean; readonly card: HTMLElement | null }

let entries: readonly StackEntry[] = []
const listeners = new Set<() => void>()
const set = (next: readonly StackEntry[]) => {
  entries = next
  listeners.forEach((l) => l())
}

export const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => { listeners.delete(l) }
}
export const getSnapshot = () => entries

export function push(id: string) {
  if (!entries.some((e) => e.id === id)) set([...entries, { id, isPhoneSheet: false, card: null }])
}

export function remove(id: string) {
  if (entries.some((e) => e.id === id)) set(entries.filter((e) => e.id !== id))
}

/** ModalCard가 자기가 폰 시트임을 알린다. 자식 효과가 먼저 돌 수 있어 항목이 없으면 만든다. */
export function setPhoneSheet(id: string, isPhoneSheet: boolean, card: HTMLElement | null) {
  const has = entries.some((e) => e.id === id)
  if (!has && !isPhoneSheet) return
  if (!has) set([...entries, { id, isPhoneSheet, card }])
  else set(entries.map((e) => (e.id === id ? { id, isPhoneSheet, card } : e)))
}

export const isTop = (id: string) => entries.length > 0 && entries[entries.length - 1].id === id
export const phoneSheetCount = () => entries.filter((e) => e.isPhoneSheet).length

/** 내 위에 쌓인 다른 모달 수. */
export function coveredBy(id: string): number {
  const i = entries.findIndex((e) => e.id === id)
  return i < 0 ? 0 : entries.length - 1 - i
}

/** 내 바로 아래에 있는 폰 시트의 카드. 없으면 null. */
export function sheetCardBelow(id: string): HTMLElement | null {
  const i = entries.findIndex((e) => e.id === id)
  for (let k = i - 1; k >= 0; k--) if (entries[k].isPhoneSheet) return entries[k].card
  return null
}
