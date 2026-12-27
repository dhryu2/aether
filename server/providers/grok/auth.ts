import { reportError } from "../../observability/report";
/**
 * Grok 인증 상태 조회(읽기 전용). 로그인은 사용자가 터미널에서 직접 한다.
 */
import fs from "node:fs";
import path from "node:path";
import type { AuthStatus, ProviderAuth } from "../types";
import { grokAuthHome } from "./env";

const STATUS_CACHE_MS = 60_000;

let statusCache: { at: number; data: AuthStatus } | null = null;
let statusGen = 0;

function authFile(): string {
  return path.join(grokAuthHome(), "auth.json");
}

function readAuthStatus(): AuthStatus {
  const file = authFile();
  try {
    if (!fs.existsSync(file)) return { loggedIn: false };
    const raw = fs.readFileSync(file, "utf8");
    const j = JSON.parse(raw) as Record<string, unknown>;
    const email =
      (typeof j.email === "string" && j.email) ||
      (typeof (j.user as { email?: string } | undefined)?.email === "string" && (j.user as { email: string }).email) ||
      undefined;
    return { loggedIn: true, email };
  } catch (e) {
    void reportError(e, { component: "providers", operation: "provider.grok.auth_status" }); console.error("[aether] grok 인증 상태 조회 실패:", String((e as Error)?.message ?? e));
    return { loggedIn: false };
  }
}

export const grokAuth: ProviderAuth = {
  async status(): Promise<AuthStatus> {
    if (statusCache && Date.now() - statusCache.at < STATUS_CACHE_MS) return statusCache.data;
    const gen = statusGen;
    const data = readAuthStatus();
    if (gen === statusGen) statusCache = { at: Date.now(), data };
    return data;
  },
  invalidate(): void {
    statusGen++;
    statusCache = null;
  },
};

export function __resetGrokAuthForTest(): void {
  grokAuth.invalidate?.();
}
