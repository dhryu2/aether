/**
 * AntigravityServices — 세션 밖 Antigravity 서비스.
 *
 * 인증은 Google 로그인(`agy acp --login`, 코드 제출 방식). 배경 작업은 격리 `agy` 한 번 실행이다.
 * 인증 방식 선택(credentials)은 없다. Google 로그인뿐이다.
 */
import type { ProviderServices } from "../types";
import { antigravityAuth } from "./auth";
import { antigravityTerminal } from "./terminal";
import { resolveAntigravityBin } from "./env";
import { cliAvailability } from "../installed";
import { listAntigravityBackgroundModels, purgeOrphanAntigravityDistillDirs, runAntigravityDistill } from "./distill";
import { readAntigravityAccountUsage } from "./usage";

/** ACP sessionId는 UUIDv4 형태다. */
const RESUME_KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isValidAntigravityResumeKey(key: string): boolean {
  return RESUME_KEY_RE.test(key);
}

export const antigravityServices: ProviderServices = {
  provider: "antigravity",
  displayName: "Antigravity",
  terminal: antigravityTerminal,
  auth: antigravityAuth,
  loginCommand: "agy acp --login",
  distill: runAntigravityDistill,
  listBackgroundModels: listAntigravityBackgroundModels,
  usage: readAntigravityAccountUsage,
  availability: () => cliAvailability(resolveAntigravityBin(), antigravityAuth),
  cleanupAtBoot: purgeOrphanAntigravityDistillDirs,
};
