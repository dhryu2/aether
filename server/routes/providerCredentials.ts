/**
 * provider 인증 방식 라우트(인증 게이트 뒤). 방식을 고를 수 있는 provider만 응답에 나온다.
 *
 *   GET    /api/provider-credentials                       → { credentials: { [provider]: state } }
 *   PUT    /api/provider-credentials/:provider/mode        { mode }
 *   PUT    /api/provider-credentials/:provider/api-key     { key }
 *   DELETE /api/provider-credentials/:provider/api-key
 *
 * 바꾼 방식은 새로 여는 세션부터 적용된다(실행 중인 세션은 그대로다).
 * 전체 키는 응답에 싣지 않는다. 상태에는 끝 4자리만 있다.
 */
import { Router, type Request, type Response } from "express";
import { st } from "../i18n";
import { listProviders, providerEntry } from "../providers/registry";
import { CredentialInputError, type ProviderCredentials } from "../providers/types";

export const providerCredentialsRouter = Router();

providerCredentialsRouter.get("/", (_req: Request, res: Response) => {
  const credentials = Object.fromEntries(listProviders().flatMap((e) => (e.services.credentials ? [[e.id, e.services.credentials.state()]] : [])));
  res.json({ credentials });
});

/** 미등록 provider는 404, 인증 방식을 고르지 않는 provider는 400으로 거절한다. */
function resolve(req: Request, res: Response): ProviderCredentials | null {
  let creds: ProviderCredentials | undefined;
  try {
    creds = providerEntry(String(req.params.provider ?? "")).services.credentials;
  } catch (err) {
    res.status(404).json({ error: String((err as Error).message) });
    return null;
  }
  if (!creds) {
    res.status(400).json({ error: st("routes.providerCredentials.notSupported") });
    return null;
  }
  return creds;
}

/** 입력 오류만 400으로 바꾸고, 나머지(디스크 오류 등)는 그대로 던져 전역 오류 처리에 맡긴다. */
function apply(res: Response, creds: ProviderCredentials, run: (c: ProviderCredentials) => void) {
  try {
    run(creds);
  } catch (err) {
    if (!(err instanceof CredentialInputError)) throw err;
    return res.status(400).json({ error: st(err.code === "invalid_key" ? "routes.providerCredentials.invalidKey" : "routes.providerCredentials.keyMissing") });
  }
  res.json(creds.state());
}

providerCredentialsRouter.put("/:provider/mode", (req: Request, res: Response) => {
  const creds = resolve(req, res);
  if (!creds) return;
  const { mode } = (req.body ?? {}) as { mode?: unknown };
  if (typeof mode !== "string" || !creds.state().modes.includes(mode as never)) return res.status(400).json({ error: st("routes.providerCredentials.modeInvalid") });
  apply(res, creds, (c) => c.setMode(mode as never));
});

providerCredentialsRouter.put("/:provider/api-key", (req: Request, res: Response) => {
  const creds = resolve(req, res);
  if (!creds) return;
  const { key } = (req.body ?? {}) as { key?: unknown };
  if (typeof key !== "string") return res.status(400).json({ error: st("routes.providerCredentials.invalidKey") });
  apply(res, creds, (c) => c.setApiKey(key));
});

providerCredentialsRouter.delete("/:provider/api-key", (req: Request, res: Response) => {
  const creds = resolve(req, res);
  if (!creds) return;
  apply(res, creds, (c) => c.setApiKey(null));
});
