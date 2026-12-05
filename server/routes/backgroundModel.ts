/**
 * 배경 요약(검색 결과 요약·세션 제목 요약) 서비스·모델 설정 라우트(인증 게이트 뒤).
 *   GET /api/background-model                    { provider, model }
 *   GET /api/background-model/models?provider=   { models }
 *   PUT /api/background-model                    { provider, model }
 *
 * 이 파일은 구체적인 서비스 이름을 모른다.
 */
import { Router, type Request, type Response } from "express";
import type { BackgroundModelChoicesResponse, BackgroundModelSetting, ModelInfo } from "../../shared/http";
import { st } from "../i18n";
import { rejectRequest, reportResponseError } from "../observability/http";
import { isValidBackgroundModelName, readBackgroundSetting, writeBackgroundSetting } from "../providers/backgroundSetting";
import { mergeModelList } from "../providers/modelCatalogMemory";
import { listProviders } from "../providers/registry";

export const backgroundModelRouter = Router();

backgroundModelRouter.get("/", (_req: Request, res: Response) => {
  const body: BackgroundModelSetting = readBackgroundSetting();
  res.json(body);
});

backgroundModelRouter.get("/models", async (req: Request, res: Response) => {
  const wanted = typeof req.query.provider === "string" ? req.query.provider.trim() : "";
  const entry = wanted ? listProviders().find((p) => p.id === wanted) : undefined;
  if (!entry) return rejectRequest(res, 400, { error: st("routes.backgroundModel.providerInvalid") });
  let live: ModelInfo[] = [];
  try {
    live = await entry.services.listBackgroundModels();
  } catch {
    // 어댑터가 일시 실패해도 기억해 둔 목록이 있으면 그대로 돌려준다.
    live = [];
  }
  const merged = mergeModelList(entry.id, live).filter(
    (m) => !m.followsAccountDefault && m.value.trim().toLowerCase() !== "default",
  );
  const body: BackgroundModelChoicesResponse = { models: merged };
  res.json(body);
});

backgroundModelRouter.put("/", (req: Request, res: Response) => {
  const raw = (req.body ?? {}) as { provider?: unknown; model?: unknown };
  if (raw.provider !== null && typeof raw.provider !== "string") {
    return rejectRequest(res, 400, { error: st("routes.backgroundModel.invalid") });
  }
  if (raw.model !== undefined && raw.model !== null && typeof raw.model !== "string") {
    return rejectRequest(res, 400, { error: st("routes.backgroundModel.invalid") });
  }
  const wantedProvider = typeof raw.provider === "string" ? raw.provider.trim() : "";
  try {
    if (!wantedProvider) {
      const saved: BackgroundModelSetting = writeBackgroundSetting({ provider: null, model: null });
      return res.json(saved);
    }
    const entry = listProviders().find((p) => p.id === wantedProvider);
    if (!entry) return rejectRequest(res, 400, { error: st("routes.backgroundModel.providerInvalid") });
    const wantedModel = typeof raw.model === "string" ? raw.model.trim() : "";
    if (wantedModel && !isValidBackgroundModelName(wantedModel)) {
      return rejectRequest(res, 400, { error: st("routes.backgroundModel.invalid") });
    }
    const saved: BackgroundModelSetting = writeBackgroundSetting({
      provider: entry.id,
      model: wantedModel || null,
    });
    return res.json(saved);
  } catch (error) {
    void reportResponseError(res, error, { component: "routes", operation: "background_model.save" });
    return res.status(500).json({ error: st("routes.common.internalError") });
  }
});
