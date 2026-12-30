// 서비스별 구독 한도 경고 캐시. LimitChip과 예약 전송 기본 시각 계산이 함께 읽는다.
import { api } from './api'
import { subscribeActiveRemote } from './remoteTarget'
import { warningWindows } from './usageLabels'
import type { UsageWindow } from './types'

type LimitSnapshot = { windows: UsageWindow[]; at: number }

const latest = new Map<string, LimitSnapshot>()
const listeners = new Set<() => void>()

// 키가 서비스 이름이라 서버가 섞인다. 서버를 바꾸면 비운다.
subscribeActiveRemote(() => {
  latest.clear()
  listeners.forEach((listener) => listener())
})

export function subscribeLimitCache(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getLimitSnapshot(provider: string): LimitSnapshot | undefined {
  return latest.get(provider)
}

export function latestLimitWindows(provider: string | undefined): readonly UsageWindow[] | undefined {
  return provider ? latest.get(provider)?.windows : undefined
}

export function refreshLimitWindows(provider: string): void {
  void api
    .accountUsage(false, provider)
    .then(({ providers }) => {
      const entry = providers.find((p) => p.provider === provider)
      if (entry && !entry.usage) return // 읽기가 늦거나 실패했다. 알던 값을 지우지 않는다.
      latest.set(provider, { windows: entry?.usage?.windowsAvailable ? warningWindows(entry.usage.windows) : [], at: Date.now() })
      listeners.forEach((listener) => listener())
    })
    .catch(() => { /* 표시만 그대로 둔다. 막히면 대화 배너가 알린다. */ })
}
