/**
 * 프로젝트별 자주 쓰는 명령 저장, 자동 감지, 안전 실행.
 * 저장은 Aether 데이터 폴더 `project-commands/<키>.json`에만 둔다(프로젝트 폴더에는 쓰지 않는다).
 * 실행은 세션당 한 번에 하나이고, 서버 비밀 환경변수를 뺀 환경으로 돈다.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  ProjectCommandItem,
  ProjectCommandRunResult,
  ProjectCommandsSaveBody,
  ProjectSuggestedCommand,
} from "../../shared/project";
import { config } from "../config";
import { modelEnv } from "../providers/modelEnv";
import { ProjectGitError } from "./projectGit";
import { projectNotesKey } from "./projectNotes";

export const MAX_SAVED = 50;
const MAX_ID = 64;
const MAX_NAME = 80;
export const MAX_COMMAND = 500;
export const MAX_OUTPUT_BYTES = 64 * 1024;
const MAX_MANIFEST_BYTES = 100 * 1024;
const MAX_NPM_SCRIPTS = 20;
const MAX_MAKE_TARGETS = 15;
const KILL_GRACE_MS = 1500;
/** 세션 수와 관계없이 서버 전체에서 동시에 도는 명령 수 상한. */
export const MAX_CONCURRENT_RUNS = 4;

const bad = () => new ProjectGitError(400, "routes.project.bodyInvalid");

const fileOf = (key: string) => path.join(config.dataDir, "project-commands", `${key}.json`);

export function readSavedCommands(projectPath: string): { key: string; saved: ProjectCommandItem[] } {
  const key = projectNotesKey(projectPath); // 메모와 같은 키 규칙(정규화 경로의 해시)
  try {
    const raw = JSON.parse(fs.readFileSync(fileOf(key), "utf8")) as { saved?: unknown };
    return { key, saved: Array.isArray(raw.saved) ? (raw.saved as ProjectCommandItem[]) : [] };
  } catch {
    return { key, saved: [] }; // 파일이 없거나 깨졌으면 빈 목록
  }
}

/** 명령 문자열 검증: 1~500자, 공백만이면 안 되고 개행 금지. */
export function parseCommand(v: unknown): string {
  if (typeof v !== "string" || v.length < 1 || v.length > MAX_COMMAND || !v.trim() || /[\r\n]/.test(v)) throw bad();
  return v;
}

export function parseCommandsBody(body: unknown): ProjectCommandsSaveBody {
  if (!body || typeof body !== "object") throw bad();
  const { saved } = body as Record<string, unknown>;
  if (!Array.isArray(saved) || saved.length > MAX_SAVED) throw bad();
  return {
    saved: saved.map((it): ProjectCommandItem => {
      if (!it || typeof it !== "object") throw bad();
      const { id, name, command } = it as Record<string, unknown>;
      if (typeof id !== "string" || id.length < 1 || id.length > MAX_ID) throw bad();
      if (typeof name !== "string" || !name.trim() || name.length > MAX_NAME) throw bad();
      return { id, name, command: parseCommand(command) };
    }),
  };
}

export function writeSavedCommands(projectPath: string, body: ProjectCommandsSaveBody): void {
  const key = projectNotesKey(projectPath);
  const dir = path.dirname(fileOf(key));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${key}.${randomUUID()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify({ saved: body.saved }), { mode: 0o600 });
  fs.renameSync(tmp, fileOf(key));
}

/** 일반 파일만 읽는다. 링크(밖을 가리킬 수 있음)·FIFO·장치는 열다가 멈추거나 밖을 읽으므로 거른다. */
function readSmall(file: string): string | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0) | (fs.constants.O_NOFOLLOW ?? 0));
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > MAX_MANIFEST_BYTES) return null;
    return fs.readFileSync(fd, "utf8");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** package.json scripts와 Makefile 타겟을 명령 후보로 뽑는다. 오류는 조용히 건너뛴다. */
export function detectSuggestedCommands(cwd: string): ProjectSuggestedCommand[] {
  const out: ProjectSuggestedCommand[] = [];
  const pkg = readSmall(path.join(cwd, "package.json"));
  if (pkg) {
    try {
      const scripts = (JSON.parse(pkg) as { scripts?: unknown }).scripts;
      if (scripts && typeof scripts === "object") {
        for (const name of Object.keys(scripts).filter((k) => /^[A-Za-z0-9:._-]+$/.test(k) && !k.startsWith("-")).slice(0, MAX_NPM_SCRIPTS)) {
          out.push({ name, command: `npm run ${name}`, source: "package.json" });
        }
      }
    } catch { /* 깨진 JSON */ }
  }
  const mk = readSmall(path.join(cwd, "Makefile"));
  if (mk) {
    const seen = new Set<string>();
    for (const m of mk.matchAll(/^([A-Za-z0-9._-]+)\s*:(?!=)/gm)) {
      const name = m[1];
      if (name.startsWith(".") || name.startsWith("-") || seen.has(name)) continue;
      seen.add(name);
      out.push({ name, command: `make ${name}`, source: "Makefile" });
      if (seen.size >= MAX_MAKE_TARGETS) break;
    }
  }
  return out;
}

type Running = { command: string; startedAt: number; child: ChildProcess; stop: (byUser: boolean) => void };

export class ProjectCommandRunner {
  /** 시간 초과(ms). 시험에서 줄여 쓴다. */
  timeoutMs = 60_000;
  private readonly running = new Map<string, Running>();

  runningOf(sessionId: string): { command: string; startedAt: number } | undefined {
    const r = this.running.get(sessionId);
    return r && { command: r.command, startedAt: r.startedAt };
  }

  cancel(sessionId: string): boolean {
    const r = this.running.get(sessionId);
    if (!r) return false;
    r.stop(true);
    return true;
  }

  disposeAll(): void {
    for (const r of this.running.values()) r.stop(true);
  }

  run(sessionId: string, cwd: string, rawCommand: unknown): Promise<ProjectCommandRunResult> {
    const command = parseCommand(rawCommand);
    if (this.running.has(sessionId) || this.running.size >= MAX_CONCURRENT_RUNS) throw new ProjectGitError(409, "routes.project.commandBusy");
    const win = process.platform === "win32";
    // -c(로그인 아님): modelEnv의 PATH를 그대로 쓰고 사용자 셸 설정 파일의 부작용을 피한다.
    const child = spawn(win ? "cmd.exe" : "/bin/sh", win ? ["/c", command] : ["-c", command], {
      cwd,
      env: modelEnv(),
      detached: !win,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const startedAt = Date.now();
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    let timedOut = false;
    let cancelled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const take = (b: Buffer) => {
      const room = MAX_OUTPUT_BYTES - size;
      if (b.length > room) truncated = true;
      if (room > 0) {
        const part = b.length > room ? b.subarray(0, room) : b;
        chunks.push(part);
        size += part.length;
      }
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);

    const signal = (sig: NodeJS.Signals) => {
      try {
        if (!win && child.pid) process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch { /* 이미 끝남 */ }
    };
    const stop = (byUser: boolean) => {
      if (byUser) cancelled = true;
      else timedOut = true;
      signal("SIGTERM");
      killTimer ??= setTimeout(() => signal("SIGKILL"), KILL_GRACE_MS);
      killTimer.unref?.();
    };
    const timer = setTimeout(() => stop(false), this.timeoutMs);
    timer.unref?.();
    this.running.set(sessionId, { command, startedAt, child, stop });

    return new Promise((resolve) => {
      let spawnError = "";
      const finish = (exitCode: number | null, sig: NodeJS.Signals | null) => {
        clearTimeout(timer);
        clearTimeout(killTimer);
        if (this.running.get(sessionId)?.child === child) this.running.delete(sessionId);
        resolve({
          command,
          exitCode,
          ...(sig ? { signal: sig } : {}),
          timedOut,
          cancelled,
          output: spawnError || Buffer.concat(chunks).toString("utf8"),
          truncated,
          durationMs: Date.now() - startedAt,
        });
      };
      child.once("error", (e) => { spawnError = e.message; finish(null, null); });
      child.once("close", finish);
    });
  }
}

export const projectCommandRunner = new ProjectCommandRunner();
