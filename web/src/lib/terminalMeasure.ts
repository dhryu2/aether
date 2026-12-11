// 임시 측정 — 터미널 입력 지연을 재서 콘솔 표로 낸다. 측정이 끝나면 이 파일과 쓰는 곳을 지운다.
//   `localStorage["aether.termMeasure"] === "1"`일 때만 켜진다.
import { api } from './api'

export function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
}

export function summarize(samples: readonly number[]) {
  const s = [...samples].sort((a, b) => a - b)
  return { n: s.length, p50: percentile(s, 50), p95: percentile(s, 95), max: s.length ? s[s.length - 1] : 0 }
}

export function measureEnabled(): boolean {
  try { return localStorage.getItem('aether.termMeasure') === '1' } catch { return false }
}

export type TerminalMeasure = { keydown(): void; written(): void; stop(): void }

/** 켜져 있지 않으면 null. 키를 누른 시각부터 그 뒤 첫 write 콜백까지의 지연과 /api/health 왕복을 30초마다·멈출 때 표로 낸다. */
export function startTerminalMeasure(): TerminalMeasure | null {
  if (!measureEnabled()) return null
  const keys: number[] = []
  const health: number[] = []
  let t0: number | null = null
  const report = () => {
    console.table({ '키 입력→화면 쓰기(ms)': summarize(keys), '/api/health 왕복(ms)': summarize(health) })
  }
  const probe = () => {
    const at = performance.now()
    void api.health().then(() => health.push(performance.now() - at), () => {})
  }
  probe()
  const probeTimer = setInterval(probe, 5000)
  const reportTimer = setInterval(report, 30_000)
  return {
    keydown() { t0 ??= performance.now() },
    written() {
      if (t0 === null) return
      keys.push(performance.now() - t0)
      t0 = null
    },
    stop() {
      clearInterval(probeTimer)
      clearInterval(reportTimer)
      report()
    },
  }
}
