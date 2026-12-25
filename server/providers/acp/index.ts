/** 등록된 외부 ACP 에이전트 하나 → 등록표 항목. */
import type { CustomAcpAgent } from "../../../shared/http";
import type { ProviderEntry } from "../registry";
import { acpCodecFor } from "./codec";
import { AcpRuntime } from "./runtime";
import { acpServices } from "./services";
import { isValidAcpResumeKey } from "./session";

export function acpProviderEntry(agent: CustomAcpAgent): ProviderEntry {
  const services = acpServices(agent);
  return {
    id: agent.id,
    services,
    distillCacheFile: `distill-model-${agent.id.replace(":", "-")}.json`, // 콜론은 윈도우 파일 이름에 쓸 수 없다
    codec: acpCodecFor(agent.id),
    isValidResumeKey: isValidAcpResumeKey,
    createRuntime: (opts) => new AcpRuntime(agent, services, opts),
  };
}
