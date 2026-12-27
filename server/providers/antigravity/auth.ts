/**
 * Antigravity 인증 상태 조회(읽기 전용). 로그인은 사용자가 터미널에서 직접 한다.
 * 별도 상태 명령이 없어 `agy models`가 성공하고 모델이 1개 이상이면 로그인된 것으로 본다.
 */
import type { AuthStatus, ProviderAuth } from "../types";
import { runAntigravityCli } from "./env";
import { parseAntigravityModelsOutput } from "./models";

const STATUS_TIMEOUT_MS = 10_000;
const STATUS_CACHE_MS = 60_000;

let statusCache: { at: number; data: AuthStatus } | null = null;
let statusGen = 0;

const AUTH_FAILURE_RE = /authentication required|not authenticated|unauthenticated|not logged in|login required|please (?:log ?in|sign ?in)|sign[- ]in required/i;

/** 인증 문구 없이 실패하면(네트워크 등) throw한다. 로그아웃으로 단정하지 않는다. */
async function probeStatus(): Promise<AuthStatus> {
  const r = await runAntigravityCli(["models"], STATUS_TIMEOUT_MS, `agy models가 ${STATUS_TIMEOUT_MS}ms를 넘겼다`);
  if (r.code === 0) {
    // 아무 출력 없이 성공한 것은 로그아웃의 증거가 아니다(비정상 실행). 캐시하지 않도록 던진다.
    if (!r.stdout.trim()) throw new Error("agy models가 출력 없이 끝났다");
    return { loggedIn: parseAntigravityModelsOutput(r.stdout).length > 0 };
  }
  if (AUTH_FAILURE_RE.test(r.stdout + "\n" + r.stderr)) return { loggedIn: false };
  throw new Error(`agy models가 실패했다(종료 코드 ${r.code ?? "-"}): ${r.stderr.trim().slice(-300)}`);
}

export const antigravityAuth: ProviderAuth = {
  async status(): Promise<AuthStatus> {
    if (statusCache && Date.now() - statusCache.at < STATUS_CACHE_MS) return statusCache.data;
    const gen = statusGen;
    const data = await probeStatus();
    if (gen === statusGen) statusCache = { at: Date.now(), data };
    return data;
  },
  invalidate(): void {
    statusGen++;
    statusCache = null;
  },
};

export function __resetAntigravityAuthForTest(): void {
  antigravityAuth.invalidate?.();
}
