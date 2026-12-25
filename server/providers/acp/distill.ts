/**
 * 외부 ACP 에이전트의 배경 작업 — 빈 임시 폴더에서 도구 없이 한 번 묻는다.
 *
 * ACP에는 도구를 끄는 표준 방법이 없다. 승인 요청은 모두 거절하고, 도구 호출 알림이 하나라도 오면
 * 곧바로 프로세스를 죽이고 결과를 버린다.
 * shortcut: 승인을 묻지 않고 도구를 돌리는 에이전트는 죽기 전에 짧은 도구 하나를 끝낼 수 있다, ACP에 도구 차단 표준이 생기면 그것을 쓴다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CustomAcpAgent } from "../../../shared/http";
import { config } from "../../config";
import { st } from "../../i18n";
import { classifyError } from "../../observability/event";
import { UnknownModelNameError, resolveAndApply } from "../distillModel";
import type { DistillOptions, RuntimeModel } from "../types";
import { blockText } from "./codec";
import { openAcpSession } from "./session";
import type { AcpHandlers, AcpStdio } from "./transport";

type Opened = Awaited<ReturnType<typeof openAcpSession>>;

const MAX_OUTPUT_CHARS = 8 * 1024 * 1024;

/** 임시 폴더와 프로세스를 어떤 경우에도 남기지 않는다. fail을 부르면 기다리던 쪽이 그 오류를 받는다. */
async function withSession<T>(agent: CustomAcpAgent, onUpdate: (u: Record<string, unknown>, fail: (e: Error) => void) => void, run: (s: Opened) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-acp-distill-"));
  let fail: (e: Error) => void = () => {};
  const failed = new Promise<never>((_, reject) => (fail = reject));
  failed.catch(() => {});
  const timer = setTimeout(() => fail(new Error(st("notice.acp.timeout", { name: agent.displayName, method: "background" }))), config.distillTimeoutMs);
  const handlers: AcpHandlers = { onUpdate: (u) => onUpdate(u, fail), onRequest: async () => ({ outcome: { outcome: "cancelled" } }) };
  const opening = openAcpSession(agent, dir, handlers);
  let stdio: AcpStdio | undefined;
  try {
    return await Promise.race([opening.then((s) => ((stdio = s.stdio), run(s))), failed]);
  } catch (error) {
    stdio?.kill();
    throw error;
  } finally {
    clearTimeout(timer);
    void opening.then((s) => s.stdio.close(), () => {}).finally(() => fs.rm(dir, { recursive: true, force: true }, () => {}));
  }
}

export const listAcpBackgroundModels = (agent: CustomAcpAgent): Promise<RuntimeModel[]> => withSession(agent, () => {}, async (s) => s.models);

export async function runAcpDistill(agent: CustomAcpAgent, prompt: string, opts?: DistillOptions): Promise<string> {
  let answer = "";
  const text = await withSession(
    agent,
    (update, fail) => {
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") fail(new Error(st("notice.distill.isolationBroken")));
      if (update.sessionUpdate === "agent_message_chunk") answer += blockText(update.content);
      if (answer.length > MAX_OUTPUT_CHARS) fail(new Error(st("notice.distill.outputTooLarge")));
    },
    async ({ stdio, sessionId, models }) => {
      const setModel = async (model: string) => {
        if (!models.some((m) => m.value === model)) throw classifyError(new UnknownModelNameError(model), "external_environment");
        await stdio.request("session/set_model", { sessionId, modelId: model });
      };
      if (opts?.use === "explicit") await setModel(opts.model);
      if (!opts) {
        await resolveAndApply(
          agent.id,
          models,
          setModel,
          (p) => runAcpDistill(agent, p, { use: "account_default" }),
          (model, p) => runAcpDistill(agent, p, { use: "explicit", model }),
        );
      }
      await stdio.request("session/prompt", { sessionId, prompt: [{ type: "text", text: prompt }] }, 0);
      return answer;
    },
  );
  if (!text.trim()) throw new Error(st("notice.acp.distillEmpty", { name: agent.displayName }));
  return text;
}
