/**
 * 배경 요약(candidate 역할)에 쓸 AI 서비스·모델 전역 설정.
 *
 * 데이터 폴더의 `background-provider.json`에 둔다. 파일이 없거나 `provider`가 비어 있으면
 * 각 세션의 서비스를 그대로 쓴다(기존 동작). 특정 서비스를 고르면 검색 결과 요약과 세션 제목 요약이
 * 그 서비스로 실행된다.
 *
 * 이 파일은 구체적인 서비스 이름을 모른다.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config";
import { FailureTracker } from "./failureTracking";
import { isWellFormedName } from "./distillModel";
import type { ProviderId } from "./types";

export type StoredBackgroundSetting = {
  provider: ProviderId | null;
  model: string | null;
};

const failures = new FailureTracker();
const settingFile = () => path.join(config.dataDir, "background-provider.json");

export function isValidBackgroundModelName(model: string): boolean {
  const trimmed = model.trim();
  return isWellFormedName(trimmed) && trimmed.toLowerCase() !== "default";
}

export function readBackgroundSetting(): StoredBackgroundSetting {
  const file = settingFile();
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("배경 작업 서비스 설정 형식이 객체가 아니다");
    }
    const rec = raw as { provider?: unknown; model?: unknown };
    if (rec.provider === null || rec.provider === undefined || rec.provider === "") {
      failures.recoveredFile(file);
      return { provider: null, model: null };
    }
    if (typeof rec.provider !== "string" || !isWellFormedName(rec.provider.trim())) {
      throw new Error("배경 작업 서비스 이름 형식이 올바르지 않다");
    }
    const provider = rec.provider.trim() as ProviderId;
    let model: string | null = null;
    if (rec.model !== null && rec.model !== undefined && rec.model !== "") {
      if (typeof rec.model !== "string" || !isValidBackgroundModelName(rec.model)) {
        throw new Error("배경 작업 모델 이름 형식이 올바르지 않다");
      }
      model = rec.model.trim();
    }
    failures.recoveredFile(file);
    return { provider, model };
  } catch (error) {
    failures.file(error, { component: "providers", operation: "background_setting.read" }, file);
    return { provider: null, model: null };
  }
}

export function writeBackgroundSetting(next: { provider: ProviderId | null; model?: string | null }): StoredBackgroundSetting {
  const file = settingFile();
  const normalized: StoredBackgroundSetting = next.provider
    ? { provider: next.provider, model: next.model?.trim() ? next.model.trim() : null }
    : { provider: null, model: null };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(normalized), { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  failures.recoveredFile(file);
  return readBackgroundSetting();
}
