// 스킬 상세의 "뒤로"를 창 껍데기에 알린다. 스킬 화면이 창 파일을 직접 가져오면 순환이 된다.
// 모바일은 화면의 스크롤 칸도 껍데기에 알려, 머리가 스크롤에 따라 유리처럼 바뀌게 한다.
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { BrainChromeCtx, type BrainBack } from './useBrainChrome'

export function BrainChrome({ children, trackScroll = false }: { children: ReactNode; trackScroll?: boolean }) {
  const [back, setBack] = useState<BrainBack | null>(null)
  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  const registerScroller = useCallback((el: HTMLElement | null) => { if (trackScroll) setScroller(el) }, [trackScroll])
  const api = useMemo(() => ({ back, setBack, scroller, registerScroller }), [back, scroller, registerScroller])
  return <BrainChromeCtx.Provider value={api}>{children}</BrainChromeCtx.Provider>
}
