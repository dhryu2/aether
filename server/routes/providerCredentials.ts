/**
 * provider 인증 방식 라우트(인증 게이트 뒤). 방식을 고를 수 있는 provider만 응답에 나온다.
 *
 *   GET    /api/provider-credentials                       → { credentials: { [provider]: state } }
 *   PUT    /api/provider-credentials/:provider/mode        { mode }
 *   PUT    /api/provider-credentials/:provider/api-key     { key }
 *   DELETE /api/provider-credentials/:provider/api-key
 *
 * 바꾸면 그 provider의 열린 세션을 일이 끝나는 대로 잠재운다. 다음 입력 때 새 방식으로 다시 뜬다.
 * 전체 키는 응답에 싣지 않는다. 상태에는 끝 4자리만 있다.
 */
import { Router, type Request, type Response } from "express";
import { requireReauth } from "../auth/reauth";
import { deliverSecurityPush } from "../push";
import { st } from "../i18n";
import { listProviders, providerEntry } from "../providers/registry";
import { CredentialInputError, type ProviderCredentials, type ProviderId } from "../providers/types";
import { sessionManager } from "../sessions/SessionManager";

export const providerCredentialsRouter = Router();

providerCredentialsRouter.get("/", (_req: Request, res: Response) => {
  const credentials = Object.fromEntries(listProviders().flatMap((e) => (e.services.credentials ? [[e.id, e.services.credentials.state()]] : [])));
  res.json({ credentials });
});

/** 미등록 provider는 404, 인증 방식을 고르지 않는 provider는 400으로 거절한다. */
function resolve(req: Request, res: Response): { id: ProviderId; creds: ProviderCredentials } | null {
  let creds: ProviderCredentials | undefined;
  let id: ProviderId;
  try {
    const entry = providerEntry(String(req.params.provider ?? ""));
    id = entry.id;
    creds = entry.services.credentials;
  } catch (err) {
    res.status(404).json({ error: String((err as Error).message) });
    return null;
  }
  if (!creds) {
    res.status(400).json({ error: st("routes.providerCredentials.notSupported") });
    return null;
  }
  return { id, creds };
}

/** 입력 오류만 400으로 바꾸고, 나머지(디스크 오류 등)는 그대로 던져 전역 오류 처리에 맡긴다. */
function notifyKey(bodyKey: "notify.security.apiKeySaved" | "notify.security.apiKeyRemoved", kind: string) {
  deliverSecurityPush({ kind, title: st("notify.security.title"), body: st(bodyKey) });
}

/** 성공하면 true. 입력 오류로 400을 보냈으면 false. */
function apply(res: Response, { id, creds }: { id: ProviderId; creds: ProviderCredentials }, run: (c: ProviderCredentials) => void): boolean {
  try {
    run(creds);
  } catch (err) {
    if (!(err instanceof CredentialInputError)) throw err;
    res.status(400).json({ error: st(err.code === "invalid_key" ? "routes.providerCredentials.invalidKey" : "routes.providerCredentials.keyMissing") });
    return false;
  }
  sessionManager.switchCredentials(id);
  res.json(creds.state());
  return true;
}

providerCredentialsRouter.put("/:provider/mode", requireReauth, (req: Request, res: Response) => {
  const target = resolve(req, res);
  if (!target) return;
  const { mode } = (req.body ?? {}) as { mode?: unknown };
  if (typeof mode !== "string" || !target.creds.state().modes.includes(mode as never)) return res.status(400).json({ error: st("routes.providerCredentials.modeInvalid") });
  apply(res, target, (c) => c.setMode(mode as never));
});

providerCredentialsRouter.put("/:provider/api-key", requireReauth, (req: Request, res: Response) => {
  const target = resolve(req, res);
  if (!target) return;
  const { key } = (req.body ?? {}) as { key?: unknown };
  if (typeof key !== "string") return res.status(400).json({ error: st("routes.providerCredentials.invalidKey") });
  if (apply(res, target, (c) => c.setApiKey(key))) notifyKey("notify.security.apiKeySaved", "api-key-saved");
});

providerCredentialsRouter.delete("/:provider/api-key", requireReauth, (req: Request, res: Response) => {
  const target = resolve(req, res);
  if (!target) return;
  if (apply(res, target, (c) => c.setApiKey(null))) notifyKey("notify.security.apiKeyRemoved", "api-key-removed");
});
