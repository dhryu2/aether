import type { ReactNode } from 'react'

/** 같은 자리에서 두 아이콘을 교차해 바꾼다(복사→완료, 보기→숨기기). 뜻은 버튼의 이름표가 알리므로 아이콘은 낭독하지 않는다. */
export function IconSwap({ on, off, children }: {
  /** true면 children을, 아니면 off를 보인다. */
  on: boolean
  off: ReactNode
  children: ReactNode
}) {
  return (
    <span aria-hidden className="icon-swap" data-on={on || undefined}>
      <span>{off}</span>
      <span>{children}</span>
    </span>
  )
}
