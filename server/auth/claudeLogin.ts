/**
 * Claude 실행 파일 위치 찾기 + 로그인 상태 조회(`claude auth status`, 읽기 전용).
 * 로그인 자체는 앱이 중계하지 않는다 — 사용자가 터미널에서 직접 한다.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "../config";
import { findOnPath, resolveExecutablePath, resolveLaunch } from "../providers/installed";
import { modelEnv } from "../providers/modelEnv";
import { FailureTracker } from "../providers/failureTracking";
import type { AuthStatus } from "../providers/types";

const failures = new FailureTracker();
const execFileAsync = promisify(execFile);

let cachedBin: string | null = null;
let statusCache: { at: number; data: AuthStatus } | null = null;
let statusGen = 0;
/** claude 절대경로 — env override → 저장해 둔 경로 → PATH → ~/.local/bin/claude → "claude". 못 찾으면 저장하지 않아 설치 직후에도 잡힌다. */
export function resolveClaudeBin(): string {
  return resolveExecutablePath(findClaudeBin());
}

function findClaudeBin(): string {
  if (config.claudeBin) return config.claudeBin;
  if (cachedBin) return cachedBin;
  const found = findOnPath("claude");
  if (found) return (cachedBin = found);
  const base = path.join(os.homedir(), ".local/bin/claude");
  // 윈도우는 확장자가 붙은 실행 파일(.exe/.cmd)을 먼저 본다(PATHEXT, findOnPath와 같은 규칙).
  const cand = [...(process.env.PATHEXT ?? "").split(";").filter(Boolean), ""].map((e) => base + e).find((f) => fs.existsSync(f));
  if (cand) return (cachedBin = cand);
  return "claude";
}

/**
 * status 서브프로세스 env — PATH에 ~/.local/bin 보강.
 * 이 허브의 비밀 변수는 여기서도 뺀다(R21) — 이 프로세스는 모델을 돌리지 않지만 같은 CLI라 규율을 맞춘다.
 */
function loginEnv(): Record<string, string> {
  const home = os.homedir();
  const extra = home ? `${path.join(home, ".local/bin")}${path.delimiter}` : "";
  return modelEnv({ PATH: extra + (process.env.PATH ?? "") }) as Record<string, string>;
}

function parseAuthStatus(out: string): AuthStatus {
  const j = JSON.parse(out) as { loggedIn?: boolean; email?: string; subscriptionType?: string };
  return { loggedIn: !!j.loggedIn, email: j.email, subscriptionType: j.subscriptionType };
}

let probing: { gen: number; promise: Promise<AuthStatus | null> } | null = null; // 진행 중인 조회 — 같은 세대의 동시 호출만 나눠 쓴다

/** `claude auth status` 1회 조회(캐시 없음, 동시 호출은 하나로 합침). 판정 불가(프로세스 오류/타임아웃/파싱실패)면 null. */
function probeAuthStatus(): Promise<AuthStatus | null> {
  const gen = statusGen;
  if (probing && probing.gen === gen) return probing.promise;
  const p = runProbe().finally(() => {
    if (probing?.promise === p) probing = null;
  });
  probing = { gen, promise: p };
  return p;
}

async function runProbe(): Promise<AuthStatus | null> {
  try {
    const launch = resolveLaunch(findClaudeBin());
    const { stdout } = await execFileAsync(launch.command, [...launch.args, "auth", "status"], { encoding: "utf8", timeout: 12_000, env: loginEnv() });
    const data = parseAuthStatus(stdout);
    failures.clear("auth.status.probe");
    return data;
  } catch (error) {
    // 비동기 execFile은 종료 코드를 code에 담는다(동기판의 status).
    const e = error as { code?: number | string; killed?: boolean; stdout?: string };
    // 미로그인이면 CLI가 답을 출력하고 종료 코드 1로 끝난다. 이를 "판정 불가"로 보면 저장 안 된 로그인이 성공으로 통과한다.
    if (e.code === 1) {
      try {
        return parseAuthStatus(e.stdout ?? "");
      } catch {
        return null; // 답 없이 실패했으면 판정 불가다.
      }
    }
    // 응답 지연은 정상 미확인 상태다.
    if (!e.killed && e.code !== "ETIMEDOUT") failures.report(error, { component: "auth", operation: "auth.status.probe", severity: "warning" });
    return null;
  }
}

export const claudeLogin = {
  /** `claude auth status`(60s 캐시) → 인증 유효성. 판정 불가면 미로그인 취급. */
  async status(): Promise<AuthStatus> {
    if (statusCache && Date.now() - statusCache.at < 60_000) return statusCache.data;
    const gen = statusGen;
    const data = (await probeAuthStatus()) ?? { loggedIn: false };
    if (gen === statusGen) statusCache = { at: Date.now(), data };
    return data;
  },
  invalidate(): void {
    statusGen++;
    statusCache = null;
    probing = null;
  },
};
