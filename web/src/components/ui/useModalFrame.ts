import { createContext, useContext, type MutableRefObject, type RefObject } from 'react'

type ModalFrame = {
  titleId: string
  descId: string
  closeRef: RefObject<HTMLButtonElement | null>
  boxRef: RefObject<HTMLDivElement | null>
  narrow: boolean
  /** modalStack에서 이 막을 가리키는 값 */
  id: string
  scrimRef: RefObject<HTMLDivElement | null>
  /** 끌어내려 닫을 때 true로 둬 닫힘 잔상(leaveGhost)을 건너뛴다 */
  skipGhost: MutableRefObject<boolean>
  /** 손 제스처로 닫을 때 부르는 콜백(미지정이면 onClose) */
  onDismiss: () => void
}

export const ModalFrameCtx = createContext<ModalFrame | null>(null)

export function useModalFrame(): ModalFrame {
  const ctx = useContext(ModalFrameCtx)
  if (!ctx) throw new Error('창 부품은 ModalShell 안에서만 쓴다')
  return ctx
}
