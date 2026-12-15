import { createContext, useContext } from 'react'

export type BrainBack = { label: string; onBack: () => void }

type Api = {
  back: BrainBack | null
  setBack: (next: BrainBack | null) => void
  /** 지금 화면의 스크롤 칸. 탭이나 로딩 분기로 칸이 바뀌면 새 칸이 등록되고, 사라지면 null로 해제된다. */
  scroller: HTMLElement | null
  registerScroller: (el: HTMLElement | null) => void
}

export const BrainChromeCtx = createContext<Api | null>(null)

export function useBrainChrome(): Api {
  const api = useContext(BrainChromeCtx)
  if (!api) throw new Error('BrainChrome missing')
  return api
}
