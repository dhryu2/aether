/**
 * 배경 작업 실행의 단일 입구.
 *
 * 호출처는 역할만 고른다. 후보를 만드는 일(검색 요약·세션 제목 요약)은 candidate, 거르는 일은 verify다.
 * 사용자가 배경 요약 서비스를 따로 골랐으면 candidate 역할만 그 서비스로 보내고, 실패해도 세션의 원래
 * 서비스로 조용히 넘기지 않는다(예상치 못한 유료 호출 차단). verify 역할은 언제나 세션 서비스를 따른다.
 * 이 파일은 구체적인 서비스 이름을 모른다.
 */
import { readBackgroundSetting } from "./backgroundSetting";
import { FailureTracker } from "./failureTracking";
import type { ProviderId, ProviderServices } from "./types";

export type BackgroundRole = "candidate" | "verify";

const failures = new FailureTracker();
let servicesLookup: (provider: ProviderId) => ProviderServices | undefined = () => undefined;

export function bindBackgroundServicesLookup(lookup: (provider: ProviderId) => ProviderServices | undefined): void {
  servicesLookup = lookup;
}

export async function backgroundDistill(services: ProviderServices, role: BackgroundRole, prompt: string, cwd: string): Promise<string> {
  if (role === "candidate") {
    const custom = readBackgroundSetting();
    if (custom.provider) {
      const target = servicesLookup(custom.provider);
      const key = `background.distill:${custom.provider}`;
      if (!target) {
        const err = new Error(`등록되지 않은 배경 작업 서비스: ${custom.provider}`);
        failures.report(err, { component: "providers", operation: "background_distill.provider_missing", provider: custom.provider }, key);
        throw err;
      }
      try {
        const out = await target.distill(prompt, cwd, custom.model ? { use: "explicit", model: custom.model } : undefined);
        failures.clear(key);
        return out;
      } catch (error) {
        failures.report(error, { component: "providers", operation: "background_distill.run", provider: custom.provider }, key);
        throw error;
      }
    }
  }
  return services.distill(prompt, cwd);
}
