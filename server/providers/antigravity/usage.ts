/**
 * Antigravity 구독 한도 — `agy usage --json` → 중립 사용량 창.
 *
 * 응답: `command.data.groups[].buckets[{id, name, window, remaining_fraction, reset_time}]`.
 * 사용률은 `1 - remaining_fraction`이다. 값을 못 읽은 칸은 지어내지 않고 건너뛴다.
 */
import type { ProviderUsage, UsageWindow } from "../types";
import { runAntigravityCli } from "./env";

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** 창 이름 → 분. 모르는 이름은 길이를 싣지 않는다(화면이 키를 그대로 보여 준다). */
const WINDOW_MINUTES: Record<string, number> = { daily: 1440, weekly: 10_080, monthly: 43_200 };
const UNIT_MINUTES: Record<string, number> = { m: 1, h: 60, d: 1440, w: 10_080 };

function parseWindowMinutes(window: string): number | undefined {
  if (WINDOW_MINUTES[window]) return WINDOW_MINUTES[window];
  const match = /^(\d+)\s*([mhdw])$/.exec(window);
  if (!match) return undefined;
  const amount = Number(match[1]);
  return amount > 0 ? amount * UNIT_MINUTES[match[2]] : undefined;
}

export function usageFromAntigravity(raw: unknown): ProviderUsage {
  const data = asRecord(asRecord(asRecord(raw)?.command)?.data);
  const groups = Array.isArray(data?.groups) ? data.groups : [];
  const windows: UsageWindow[] = [];
  for (const g of groups) {
    const groupRec = asRecord(g);
    const group = typeof groupRec?.name === "string" ? groupRec.name.trim() : "";
    const buckets = groupRec?.buckets;
    for (const b of Array.isArray(buckets) ? buckets : []) {
      const rec = asRecord(b);
      const remaining = rec?.remaining_fraction;
      if (!rec || typeof remaining !== "number" || !Number.isFinite(remaining)) continue;
      const window = typeof rec.window === "string" ? rec.window.trim().toLowerCase() : "";
      const id = typeof rec.id === "string" && rec.id ? rec.id : window || "bucket";
      const reset = typeof rec.reset_time === "string" ? Date.parse(rec.reset_time) : NaN;
      const windowMinutes = parseWindowMinutes(window);
      windows.push({
        key: id,
        utilization: Math.round(Math.min(1, Math.max(0, 1 - remaining)) * 100),
        resetsAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null,
        ...(windowMinutes ? { windowMinutes } : {}),
        ...(group ? { group } : {}),
      });
    }
  }
  return { windowsAvailable: windows.length > 0, windows };
}

/**
 * 세션 없이 계정 한도를 읽는다. 모델을 부르지 않는다. 시간 안에 답이 없거나 실패하면 throw하고,
 * 띄운 프로세스는 어떤 경우에도 남기지 않는다.
 */
export async function readAntigravityAccountUsage(timeoutMs: number): Promise<ProviderUsage> {
  const r = await runAntigravityCli(["usage", "--json"], timeoutMs, `agy 사용량 조회가 ${timeoutMs}ms를 넘겼다`);
  if (r.code !== 0) throw new Error(`agy 사용량 조회가 실패했다(종료 코드 ${r.code ?? "-"})`);
  return usageFromAntigravity(JSON.parse(r.stdout));
}
