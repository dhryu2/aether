/**
 * agy 자식 프로세스에 넘길 환경과 실행 파일 찾기.
 *
 * 허브 비밀은 `modelEnv()`가 걷어낸다. HOME은 바꾸지 않는다(로그인이 키체인에 있다).
 * 사용자가 쓰는 GEMINI_API_KEY 같은 값은 건드리지 않는다.
 */
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "../../config";
import { findOnPath, resolveLaunch } from "../installed";
import { modelEnv } from "../modelEnv";

let cachedBin: string | null = null;

export function resolveAntigravityBin(): string {
  if (config.antigravityBin) return config.antigravityBin;
  if (cachedBin) return cachedBin;
  const found = findOnPath("agy");
  if (found) return (cachedBin = found);
  // 설치 프로그램의 기본 위치. 서비스의 PATH에 개인 경로를 넣지 않으려고 어댑터가 직접 찾는다.
  const home = os.homedir();
  const bases = [path.join(home, ".local", "bin", "agy"), path.join(home, "AppData", "Local", "agy", "bin", "agy")];
  const exts = [...(process.env.PATHEXT ?? "").split(";").filter(Boolean), ""];
  const own = bases.flatMap((b) => exts.map((e) => b + e)).find((f) => fs.existsSync(f));
  if (own) return (cachedBin = own);
  return "agy"; // 못 찾으면 저장하지 않는다. 설치 직후에 재시작 없이 잡히게 하려는 것이다.
}

export function resetAntigravityBinCache(): void {
  cachedBin = null;
}

/** 걸러진 허브 환경. `extra`는 그 뒤에 얹는다. */
export function antigravityChildEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  return modelEnv(extra);
}

/**
 * agy CLI를 한 번 돌려 출력을 모은다. 시간이 지나면 reject하고, 자식은 어떤 경우에도 남기지 않는다.
 * 출력은 utf8로 이어 디코딩하고(청크 경계에서 글자가 깨지지 않게), 종료는 `close`로 기다린다(출력이 다 비워진 뒤).
 */
export async function runAntigravityCli(args: readonly string[], timeoutMs: number, timeoutMessage: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const proc = spawnAntigravityCli(args);
  let stdout = "";
  let stderr = "";
  proc.stdout?.setEncoding("utf8").on("data", (d: string) => (stdout += d));
  proc.stderr?.setEncoding("utf8").on("data", (d: string) => (stderr = (stderr + d).slice(-8 * 1024)));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      proc.on("error", reject);
      proc.on("close", resolve);
    });
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timer);
    try {
      proc.kill("SIGKILL");
    } catch {
      /* 이미 끝났으면 무해 */
    }
  }
}

/**
 * agy CLI를 띄운다. 대화 ACP(`AntigravityStdio`)가 아닌 모델 목록·사용량·배경 작업이 여기를 탄다.
 * 환경은 항상 `antigravityChildEnv()`를 지난다. 호출자가 env를 잊어도 허브 비밀이 안 샌다.
 */
export function spawnAntigravityCli(
  args: readonly string[],
  opts?: Pick<SpawnOptions, "cwd"> & { stdin?: "ignore" | "pipe" },
): ChildProcess {
  const launch = resolveLaunch(resolveAntigravityBin());
  return spawn(launch.command, [...launch.args, ...args], {
    stdio: [opts?.stdin ?? "ignore", "pipe", "pipe"],
    env: antigravityChildEnv(),
    cwd: opts?.cwd,
  });
}
