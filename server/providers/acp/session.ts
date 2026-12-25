/** 에이전트를 띄워 세션 하나를 여는 공통 순서와, 여는 응답에서 읽는 값들. */
import type { CustomAcpAgent } from "../../../shared/http";
import { st } from "../../i18n";
import type { RuntimeModel } from "../types";
import { AcpStdio, rec, type AcpHandlers } from "./transport";

/** 에이전트가 준 식별자는 이어 가기와 명령줄 인자에 다시 쓰인다. 제어문자, 경로 문자, 옵션처럼 읽히는 값을 막는다. */
export function isValidAcpResumeKey(key: string): boolean {
  return /^[^\u0000-\u001f\u007f\\/]{1,128}$/.test(key) && !key.includes("..") && !/^[-.\s]/.test(key);
}

/** 모델 목록은 선택 기능이라 없을 수 있다. 없으면 빈 목록이고 에이전트 기본 모델을 쓴다. */
export function readAcpModels(session: unknown): RuntimeModel[] {
  const state = rec(rec(session)?.models);
  const rows = (Array.isArray(state?.availableModels) ? state.availableModels : []).map(rec);
  return rows.flatMap((m) => {
    const value = typeof m?.modelId === "string" ? m.modelId.trim() : "";
    if (!value) return [];
    const displayName = typeof m?.name === "string" && m.name.trim() ? m.name.trim() : value;
    return [{ value, displayName, isDefault: value === state?.currentModelId, supportsEffort: false, supportedEffortLevels: [] }];
  });
}

/** 대화 실행부 밖에서 잠깐 쓰는 세션. 다 쓰면 호출자가 닫는다. 여는 데 실패하면 여기서 닫고 던진다. */
export async function openAcpSession(agent: CustomAcpAgent, cwd: string, handlers: AcpHandlers, resumeKey?: string): Promise<{ stdio: AcpStdio; sessionId: string; models: RuntimeModel[] }> {
  const stdio = new AcpStdio(agent, cwd, handlers);
  try {
    await stdio.initialize();
    const params = { cwd, mcpServers: [], ...(resumeKey ? { sessionId: resumeKey } : {}) };
    const session = await stdio.request(resumeKey ? "session/load" : "session/new", params);
    const sessionId = resumeKey ?? rec(session)?.sessionId;
    if (typeof sessionId !== "string" || !sessionId) throw new Error(st("notice.acp.noSessionId", { name: agent.displayName }));
    return { stdio, sessionId, models: readAcpModels(session) };
  } catch (error) {
    await stdio.close();
    throw error;
  }
}
