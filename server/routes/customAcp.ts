/**
 * 외부 ACP 에이전트 등록 REST(`/api/providers/custom-acp`).
 *   GET    /      등록된 목록
 *   POST   /      검사, 저장, 즉시 등록(비밀번호 재확인)
 *   DELETE /:id   열린 세션이 없을 때만 지운다(비밀번호 재확인)
 *
 * 첫 설정 서버도 `providers.ts`를 쓰므로 따로 둔다. 데이터 폴더를 정하기 전에는 등록할 수 없다.
 */
import { Router, type Request, type Response } from "express";
import type { CustomAcpAgentsResponse } from "../../shared/http";
import { requireReauth, requireRemoteAllowed } from "../auth/reauth";
import { st } from "../i18n";
import { reportResponseError } from "../observability/http";
import { readBackgroundSetting } from "../providers/backgroundSetting";
import { addCustomAgent, listCustomAgents, removeCustomAgent } from "../providers/registry";
import { deliverSecurityPush } from "../push";
import { sessionManager } from "../sessions/SessionManager";

export const customAcpRouter = Router();

customAcpRouter.get("/", (_req: Request, res: Response) => {
  const body: CustomAcpAgentsResponse = { agents: listCustomAgents() };
  res.json(body);
});

// 이 컴퓨터에서 실행할 명령을 저장하는 일이라, 원격 명령 실행을 꺼 두었으면 원격 등록도 막는다.
customAcpRouter.post("/", requireRemoteAllowed("remoteShellCommands"), requireReauth, (req: Request, res: Response) => {
  let added: ReturnType<typeof addCustomAgent>;
  try {
    added = addCustomAgent(req.body);
  } catch (error) {
    void reportResponseError(res, error, { component: "routes", operation: "custom_acp.save" });
    return res.status(500).json({ error: st("routes.common.internalError") });
  }
  if ("error" in added) return res.status(added.error === "duplicate" || added.error === "limit" ? 409 : 400).json({ error: st(`routes.customAcp.${added.error}`), code: added.error });
  deliverSecurityPush({ kind: "acp-agent-added", title: st("notify.security.title"), body: st("notify.security.acpAdded", { name: added.value.displayName }) });
  res.status(201).json(added.value);
});

// 확인과 삭제 사이에 기다림이 없어, 그 틈에 새 세션이 끼어들 수 없다.
customAcpRouter.delete("/:id", requireReauth, (req: Request, res: Response) => {
  const id = String(req.params.id);
  if (!listCustomAgents().some((a) => a.id === id)) return res.status(404).json({ error: st("routes.customAcp.notFound") });
  if (sessionManager.isProviderInUse(id)) return res.status(409).json({ error: st("routes.customAcp.inUse") });
  if (readBackgroundSetting().provider === id) return res.status(409).json({ error: st("routes.customAcp.backgroundInUse") });
  try {
    removeCustomAgent(id);
  } catch (error) {
    void reportResponseError(res, error, { component: "routes", operation: "custom_acp.remove" });
    return res.status(500).json({ error: st("routes.common.internalError") });
  }
  res.json({ ok: true });
});
