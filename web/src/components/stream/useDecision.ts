import { useState } from 'react'

/**
 * 승인·거부·답변 버튼 묶음의 보내는 중 상태. 누른 버튼은 색을 지킨 채 진행 표시가 돌고 나머지는 잠긴다.
 * 서버가 받으면 카드가 결과로 바뀔 때까지 그대로 두고, 실패하면 풀어서 다시 누를 수 있게 한다.
 */
export function useDecision<K extends string>() {
  const [sent, setSent] = useState<K | null>(null)
  const run = async (key: K, send: () => Promise<boolean>) => {
    if (sent) return
    setSent(key)
    if (!(await send())) setSent(null)
  }
  const btn = (key: K, send: () => Promise<boolean>, disabled = false) => ({
    busy: sent === key,
    disabled: disabled || !!sent,
    onClick: () => void run(key, send),
  })
  return { sent, run, btn }
}
