import { reportError } from "../../observability/report";
/**
 * Codex 인증 상태 조회(읽기 전용). 로그인은 사용자가 터미널에서 직접 한다.
 *
 * 상대는 대화 스레드를 만들지 않는 인증 전용 프로세스다(`codex/control.ts`) — 세션이 하나도 없을 때도
 * 설정 화면이 상태를 물어보기 때문이다.
 */
import { controlRequest, disposeControl } from "../../codex/control";
import type { AuthStatus, ProviderAuth } from "../types";
import type { Account } from "../../codex/protocol/v2/Account";
import type { GetAccountResponse } from "../../codex/protocol/v2/GetAccountResponse";

/** 상태 조회를 다시 물어보기까지 기다리는 시간. 조회 한 번이 프로세스를 띄우므로 짧게 반복하지 않는다. */
const STATUS_CACHE_MS = 60_000;

let statusCache: { at: number; data: AuthStatus } | null = null;
let statusGen = 0;

/** app-server가 준 계정 정보를 화면이 아는 모양으로 옮긴다. */
function toAuthStatus(account: Account | null): AuthStatus {
  if (!account) return { loggedIn: false };
  if (account.type === "chatgpt") return { loggedIn: true, email: account.email ?? undefined, subscriptionType: account.planType ?? undefined };
  // API 키·Bedrock 자격증명도 로그인은 로그인이다 — 구독 종류 자리에 방식 이름을 넣어 화면이 구분할 수 있게 한다.
  return { loggedIn: true, subscriptionType: account.type };
}

export const codexAuth: ProviderAuth = {
  async status(): Promise<AuthStatus> {
    if (statusCache && Date.now() - statusCache.at < STATUS_CACHE_MS) return statusCache.data;
    const gen = statusGen;
    let data: AuthStatus = { loggedIn: false };
    try {
      const res = await controlRequest<GetAccountResponse>("account/read", { refreshToken: false });
      data = toAuthStatus(res.account ?? null);
    } catch (e) {
      // 판정 불가는 미로그인으로 답한다(Claude와 같은 규율).
      void reportError(e, { component: "providers", operation: "provider.codex.auth_status" }); console.error("[aether] codex 인증 상태 조회 실패:", String((e as Error)?.message ?? e));
    }
    if (gen === statusGen) statusCache = { at: Date.now(), data };
    return data;
  },

  invalidate(): void {
    statusGen++;
    statusCache = null;
  },

  dispose(): void {
    disposeControl();
  },
};

/** 테스트 전용 — 모듈에 남는 상태 캐시를 지운다. */
export function __resetCodexAuthForTest(): void {
  codexAuth.invalidate?.();
}
