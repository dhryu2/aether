/**
 * Antigravity 모델 목록 읽기 — `session/new`·`session/resume` 응답의 `models`에서 중립 목록을 만든다.
 *
 * 모델 이름에 강도가 들어 있다(`…-high`, `…-low`). 강도를 따로 고르는 기능은 없으므로 이름을 그대로 보이고,
 * 중립 필드(`supportsEffort`, `followsAccountDefault`, `movingAlias`)는 채우지 않는다.
 */
import type { RuntimeModel } from "../types";

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export function readAntigravityModels(sessionResult: unknown): RuntimeModel[] {
  const state = asRecord(asRecord(sessionResult)?.models);
  const current = typeof state?.currentModelId === "string" ? state.currentModelId : undefined;
  const list = Array.isArray(state?.availableModels) ? state.availableModels : [];
  const models: RuntimeModel[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    const value = String(rec?.modelId ?? "").trim();
    if (!value) continue;
    models.push({
      value,
      displayName: typeof rec?.name === "string" && rec.name.trim() ? rec.name : value,
      isDefault: value === current,
      supportsEffort: false,
      supportedEffortLevels: [],
    });
  }
  if (models.length && !models.some((m) => m.isDefault)) models[0].isDefault = true;
  return models;
}

/** `agy models` 출력(첫 줄 안내 뒤 `슬러그<탭>이름` 줄들) → 중립 목록. 기본 모델은 알 수 없다. */
export function parseAntigravityModelsOutput(stdout: string): RuntimeModel[] {
  const models: RuntimeModel[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const [slug, ...rest] = line.split("\t");
    if (!rest.length || !slug.trim() || /\s/.test(slug.trim())) continue;
    const value = slug.trim();
    models.push({ value, displayName: rest.join("\t").trim() || value, isDefault: false, supportsEffort: false, supportedEffortLevels: [] });
  }
  if (models.length) models[0].isDefault = true;
  return models;
}
