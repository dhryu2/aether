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

/**
 * 한도 초과 오류 문구. 영어 문구만 오므로 대소문자는 가리지 않는다.
 * 문장 속 숫자 429("line 429 failed")는 한도가 아니다. 429는 HTTP·상태 표기가 붙었거나 구조화 상태코드일 때만 인정한다.
 */
const RATE_LIMIT_RE =
  /\b(?:http|status|error)(?: code)?[ :=_-]*429\b|\b429 too many|quota exceeded|rate[ _-]?limit|resource[ _]exhausted|too many requests|(?:limit|quota) reached|exhausted.*capacity|out of.*quota|quota.*reset|usage limit/i;

/** 한도 초과 오류인가. 오류 문구 또는 구조화된 HTTP 상태코드(429)로 판별한다. */
export function isAntigravityRateLimit(message: string, status?: number): boolean {
  return status === 429 || RATE_LIMIT_RE.test(message);
}

/**
 * 답변 글 끝에 붙은 한도 안내를 찾는다. agy는 한도에 막혀도 오류를 내지 않고, 안내를 글로 보낸 뒤 정상 종료한다.
 * shortcut: 마지막 줄이 ⚠로 시작하고 한도 문구가 있을 때만 본다. agy가 표시를 바꾸면 놓친다. 구조화된 신호가 생기면 그쪽으로 옮긴다.
 */
export function antigravityLimitLine(text: string, now = Date.now()): { message: string; resetsAt?: number } | undefined {
  const message = text.trimEnd().split("\n").pop()!.trim();
  if (!message.startsWith("⚠") || !isAntigravityRateLimit(message)) return undefined;
  // 끝까지 아는 표기일 때만 읽는다. 일부만 읽으면 일찍 깨어 다시 막힌다.
  const span = /resets? in\s+((?:\d+\s*[dhms]\s*)+)\W*$/i.exec(message)?.[1];
  if (!span) return { message };
  const unitMs: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };
  const ms = [...span.matchAll(/(\d+)\s*([dhms])/gi)].reduce((sum, [, n, unit]) => sum + Number(n) * unitMs[unit.toLowerCase()], 0);
  return { message, resetsAt: now + ms };
}

/** 모델 이름과 그룹 이름을 영숫자만 남겨 견준다(예: "gemini-3-pro" ↔ "Gemini 3 Pro"). */
const GENERIC_WORDS = new Set(["model", "models", "and"]);
const squash = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * 한도가 풀리는 시각(ms)을 고른다. 풀린 줄 알고 일찍 깨어 다시 막히지 않도록 확실할 때만 값을 낸다.
 * 현재 모델과 이름이 겹치는 그룹이 있으면 그 그룹 창만 본다.
 * 100% 창이 있으면 그중 가장 늦게 풀리는 시각, 없고 그룹이 정해졌으면 그 그룹의 가장 이른 미래 시각, 그 밖에는 undefined다.
 */
export function antigravityLimitResetsAt(windows: UsageWindow[], model: string | undefined, now = Date.now()): number | undefined {
  const m = model ? squash(model) : "";
  // 실제 그룹 이름은 "Gemini Models"·"Claude and GPT models"처럼 일반어가 섞여 있어, 의미 있는 단어가 모델 ID에 들어 있는지로 본다.
  const hit = (group: string) => {
    const g = squash(group);
    return !!g && (m.includes(g) || g.includes(m) || group.toLowerCase().split(/[^a-z0-9]+/).some((t) => t.length >= 2 && !GENERIC_WORDS.has(t) && m.includes(t)));
  };
  const matched = m ? windows.filter((w) => w.group && hit(w.group)) : [];
  const future = (matched.length ? matched : windows).flatMap((w) => {
    const t = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
    return Number.isFinite(t) && t > now ? [{ t, full: (w.utilization ?? 0) >= 100 }] : [];
  });
  const full = future.filter((w) => w.full).map((w) => w.t);
  if (full.length) return Math.max(...full);
  return matched.length && future.length ? Math.min(...future.map((w) => w.t)) : undefined;
}
