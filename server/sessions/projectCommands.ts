/**
 * 프로젝트별 자주 쓰는 명령 저장, 자동 감지, 안전 실행.
 * 저장은 Aether 데이터 폴더 `project-commands/<키>.json`에만 둔다(프로젝트 폴더에는 쓰지 않는다).
 * 실행은 세션당 한 번에 하나이고, 서버 비밀 환경변수를 뺀 환경으로 돈다.
 * 실행은 화면 연결과 무관하게 계속되고, 구독자는 언제 붙어도 지금까지의 출력(또는 마지막 결과)부터 받는다.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type {
  ProjectCommandItem,
  ProjectCommandRunResult,
  ProjectCommandStreamEvent,
  ProjectCommandsSaveBody,
  ProjectSuggestedCommand,
} from "../../shared/project";
import { config } from "../config";
import { reportError } from "../observability/report";
import { modelEnv } from "../providers/modelEnv";
import { ProjectGitError } from "./projectGit";
import { projectNotesKey } from "./projectNotes";

export const MAX_SAVED = 50;
const MAX_ID = 64;
const MAX_NAME = 80;
export const MAX_COMMAND = 500;
export const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_MANIFEST_BYTES = 100 * 1024;
const MAX_NPM_SCRIPTS = 20;
const MAX_MAKE_TARGETS = 15;
const MAX_PY_SCRIPTS = 20;
const MAX_JUST_RECIPES = 15;
/** 끝난 실행의 결과를 메모리에 남기는 키 수. */
export const MAX_KEPT_RESULTS = 20;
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
export function readSmall(file: string): string | null {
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

/** pyproject.toml의 스크립트 표 이름만 읽는 작은 파서. 표 머리부터 다음 표 전까지의 `이름 = ` 줄만 본다. */
function pyScripts(toml: string): { name: string; command: string }[] {
  const out: { name: string; command: string }[] = [];
  const seen = new Set<string>(["pytest"]);
  let table = "";
  for (const line of toml.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) {
      table = /^\s*\[\s*(project\.scripts|tool\.poetry\.scripts)\s*\]\s*(?:#.*)?$/.exec(line)?.[1] ?? "";
      continue;
    }
    if (!table) continue;
    const m = /^\s*(?:"([^"]*)"|'([^']*)'|([A-Za-z0-9._-]+))\s*=/.exec(line);
    const name = m?.[1] ?? m?.[2] ?? m?.[3];
    if (!name || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, command: table === "project.scripts" ? name : `poetry run ${name}` });
    if (out.length >= MAX_PY_SCRIPTS) break;
  }
  return out;
}

/** justfile에서 인자 없이 `just <이름>`으로 돌릴 수 있는 공개 레시피 이름. */
function justRecipes(text: string): string[] {
  const out: string[] = [];
  let isPrivate = false;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || /^\s*#/.test(raw)) continue;
    if (/^\[.*\]\s*$/.test(raw)) {
      if (/\bprivate\b/.test(raw)) isPrivate = true;
      continue;
    }
    const hidden = isPrivate;
    isPrivate = false;
    if (/^(?:set|alias|import|mod|export|unexport)\s/.test(raw)) continue;
    // 기본값 안의 콜론·공백이 인자 구분을 흐리지 않게 따옴표와 괄호 묶음을 한 글자로 접는다.
    let line = raw.replace(/"(?:\\.|[^"\\])*"|'[^']*'|`[^`]*`/g, "Q");
    for (let prev = ""; prev !== line; ) { prev = line; line = line.replace(/\([^()]*\)/g, "Q"); }
    const m = /^@?([A-Za-z_][A-Za-z0-9_-]*)(\s+[^:]*)?:(?!=)/.exec(line);
    if (!m || hidden || m[1].startsWith("_") || out.includes(m[1])) continue;
    const params = (m[2] ?? "").replace(/\s*=\s*/g, "=").split(/\s+/).filter(Boolean);
    if (params.some((x) => !x.includes("=") && !x.startsWith("*"))) continue;
    out.push(m[1]);
    if (out.length >= MAX_JUST_RECIPES) break;
  }
  return out;
}

/** 프로젝트 설정 파일(package.json, Makefile 등)에서 명령 후보를 뽑는다. 오류는 조용히 건너뛴다. */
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
  if (readSmall(path.join(cwd, "Cargo.toml")) !== null) {
    for (const name of ["test", "check", "build"]) out.push({ name, command: `cargo ${name}`, source: "Cargo.toml" });
  }
  const py = readSmall(path.join(cwd, "pyproject.toml"));
  if (py !== null) {
    out.push({ name: "pytest", command: "pytest", source: "pyproject.toml" });
    for (const x of pyScripts(py)) out.push({ ...x, source: "pyproject.toml" });
  }
  if (readSmall(path.join(cwd, "go.mod")) !== null) {
    for (const name of ["test", "build"]) out.push({ name, command: `go ${name} ./...`, source: "go.mod" });
  }
  // 대소문자를 구분하지 않는 파일 시스템에서는 두 이름이 같은 파일이라 하나만 읽는다.
  const just = readSmall(path.join(cwd, "justfile")) ?? readSmall(path.join(cwd, "Justfile"));
  if (just) for (const name of justRecipes(just)) out.push({ name, command: `just ${name}`, source: "justfile" });
  return out;
}

/** 출력의 마지막 MAX_OUTPUT_BYTES만 남긴다. 고정 버퍼라 청크가 아무리 잘게 와도 메모리가 늘지 않는다. */
class OutputTail {
  private readonly buf = Buffer.alloc(MAX_OUTPUT_BYTES * 2);
  private len = 0;
  private total = 0;

  push(text: string): void {
    const b = Buffer.from(text);
    this.total += b.length;
    if (b.length >= MAX_OUTPUT_BYTES) {
      this.len = b.copy(this.buf, 0, b.length - MAX_OUTPUT_BYTES);
      return;
    }
    if (this.len + b.length > this.buf.length) {
      this.buf.copyWithin(0, this.len - MAX_OUTPUT_BYTES, this.len);
      this.len = MAX_OUTPUT_BYTES;
    }
    this.len += b.copy(this.buf, this.len);
  }

  read(): { output: string; truncated: boolean } {
    const truncated = this.total > MAX_OUTPUT_BYTES;
    let start = Math.max(0, this.len - MAX_OUTPUT_BYTES);
    // 자른 자리가 글자 중간이면 이어지는 바이트를 건너뛴다.
    if (truncated) while (start < this.len && (this.buf[start] & 0xc0) === 0x80) start++;
    return { output: this.buf.toString("utf8", start, this.len), truncated };
  }
}

type Listener = (event: ProjectCommandStreamEvent) => void;
type Running = { command: string; startedAt: number; child: ChildProcess; tail: OutputTail; stop: (byUser: boolean) => void };

export class ProjectCommandRunner {
  /** 시간 초과(ms). 시험에서 줄여 쓴다. */
  timeoutMs = 1_800_000;
  private readonly running = new Map<string, Running>();
  private readonly results = new Map<string, ProjectCommandRunResult>();
  private readonly listeners = new Map<string, Set<Listener>>();

  runningOf(sessionId: string): { command: string; startedAt: number } | undefined {
    const r = this.running.get(sessionId);
    return r && { command: r.command, startedAt: r.startedAt };
  }

  /** 지금 상태(snapshot)를 먼저 주고 이후 사건을 이어 준다. 동기로 처리하므로 그 사이에 청크가 빠지거나 겹치지 않는다. */
  subscribe(key: string, fn: Listener): () => void {
    let set = this.listeners.get(key);
    if (!set) this.listeners.set(key, (set = new Set()));
    set.add(fn);
    this.send(fn, this.snapshot(key));
    return () => {
      set.delete(fn);
      if (!set.size && this.listeners.get(key) === set) this.listeners.delete(key);
    };
  }

  private snapshot(key: string): ProjectCommandStreamEvent {
    const r = this.running.get(key);
    if (r) return { type: "snapshot", running: { command: r.command, startedAt: r.startedAt, ...r.tail.read() } };
    const result = this.results.get(key);
    return { type: "snapshot", ...(result ? { result } : {}) };
  }

  private send(fn: Listener, event: ProjectCommandStreamEvent): void {
    try {
      fn(event);
    } catch (error) {
      // 한 구독자의 실패가 다른 구독자나 실행을 깨지 않게 한다.
      void reportError(error, { component: "sessions", operation: "project_commands.listener" });
    }
  }

  private emit(key: string, event: ProjectCommandStreamEvent): void {
    for (const fn of this.listeners.get(key) ?? []) this.send(fn, event);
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

  /** 검증 실패·중복 실행은 바로 던진다. 돌려준 promise는 거부되지 않는다. */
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
    const tail = new OutputTail();
    let timedOut = false;
    let cancelled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const append = (text: string) => {
      if (!text) return;
      tail.push(text);
      this.emit(sessionId, { type: "chunk", text });
    };
    // stdout과 stderr는 따로 디코딩해야 청크 경계에서 나뉜 글자가 섞이지 않는다.
    const decoders = [child.stdout, child.stderr].map((stream) => {
      const decoder = new StringDecoder("utf8");
      stream?.on("data", (b: Buffer) => append(decoder.write(b)));
      return decoder;
    });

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
    this.running.set(sessionId, { command, startedAt, child, tail, stop });
    this.results.delete(sessionId);
    this.emit(sessionId, this.snapshot(sessionId));

    return new Promise((resolve) => {
      let done = false;
      const finish = (exitCode: number | null, sig: NodeJS.Signals | null, spawnError?: string) => {
        if (done) return; // error 뒤에 close가 또 온다
        done = true;
        clearTimeout(timer);
        clearTimeout(killTimer);
        for (const decoder of decoders) append(decoder.end());
        if (this.running.get(sessionId)?.child === child) this.running.delete(sessionId);
        const read = tail.read();
        const result: ProjectCommandRunResult = {
          command,
          exitCode,
          ...(sig ? { signal: sig } : {}),
          timedOut,
          cancelled,
          output: spawnError || read.output,
          truncated: read.truncated,
          durationMs: Date.now() - startedAt,
        };
        this.results.set(sessionId, result);
        if (this.results.size > MAX_KEPT_RESULTS) this.results.delete(this.results.keys().next().value!);
        this.emit(sessionId, { type: "done", result });
        resolve(result);
      };
      child.once("error", (e) => finish(null, null, e.message));
      child.once("close", (code, sig) => finish(code, sig));
    });
  }
}

export const projectCommandRunner = new ProjectCommandRunner();
