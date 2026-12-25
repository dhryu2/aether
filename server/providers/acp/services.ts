/** 외부 ACP 에이전트의 세션 밖 서비스. 로그인 상태를 묻는 표준이 없어 실행 프로그램이 있는지만 본다. */
import type { CustomAcpAgent } from "../../../shared/http";
import { isCommandInstalled } from "../installed";
import type { ProviderServices } from "../types";
import { listAcpBackgroundModels, runAcpDistill } from "./distill";
import { acpTerminal } from "./terminal";

export function acpServices(agent: CustomAcpAgent): ProviderServices {
  return {
    provider: agent.id,
    displayName: agent.displayName,
    terminal: acpTerminal(agent),
    distill: (prompt, _cwd, opts) => runAcpDistill(agent, prompt, opts),
    listBackgroundModels: () => listAcpBackgroundModels(agent),
    availability: async () => (isCommandInstalled(agent.command) ? { available: true } : { available: false, reason: "not_installed" }),
  };
}
