import { FailureTracker } from "../providers/failureTracking";
import { classifyError } from "../observability/event";
/**
 * 작업 복사본 — git worktree.
 *
 * 실행기(Claude·Codex·Grok) 프로토콜이 아니다. 원 폴더를 건드리지 않는 디스크 복사본을 만들고
 * 그 경로를 세션 cwd로 올린다. 코어가 소유한다.
 *
 * 경로는 원 저장소 밖이어야 한다. 저장소 안에 만들면 git이 거절한다.
 */
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { config } from "../config";
import { st } from "../i18n";
import { findOnPath } from "../providers/installed";
import { modelEnv } from "../providers/modelEnv";
import type { IsolatedWorkspace } from "../providers/types";
import { countLines, parseUnifiedDiff, patch, readBefore, type MutationPreview } from "./mutationPreview";
import { resolveFileUnderCwd } from "./safePath";

const failures = new FailureTracker();
const execFileP = promisify(execFile);

/** git 실행 파일의 절대 경로. 이름만 넘기면 윈도우가 현재 폴더에서 먼저 찾으므로, 없으면 이름으로 되돌아가지 않고 ENOENT로 실패한다. */
function gitBin(): string {
  const bin = findOnPath("git");
  if (!bin) throw Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" });
  return bin;
}

/** 작업 복사본을 만들거나 다룰 수 없는 사정. 문구는 경로나 git 출력 없이 사용자에게 그대로 보여도 된다. */
export class WorkspaceCopyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceCopyError";
  }
}

function worktreeRoot(): string {
  return config.worktreeDir;
}

/** Aether가 만들고 관리하는 작업 복사본 경계. 원 프로젝트는 이 경계 밖에 있다. */
export function isManagedWorkspacePath(file: string): boolean {
  const configured = worktreeRoot();
  let root = configured;
  try { root = fs.realpathSync(root); } catch {
    // 선택적 작업 복사본 루트가 없거나 해소되지 않으면 설정된 경계로 판정한다.
  }
  return [configured, root].some(base => {
    const rel = path.relative(base, file);
    return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  });
}

function isolatedPath(sessionId: string): string {
  return path.join(worktreeRoot(), sessionId);
}

/**
 * 받은 폴더의 .git 설정(훅·fsmonitor·필터)이 허브의 git 호출에서 실행되지 않게 하는 고정 설정.
 * aether.guard는 환경변수 설정이 실제로 먹는지 확인하는 표식이다.
 */
const GUARD_PAIRS: [string, string][] = [
  ["aether.guard", "1"],
  ["core.fsmonitor", "false"],
  ["core.hooksPath", "/dev/null"],
  ["safe.bareRepository", "explicit"],
  // 아래는 저장소 설정이 외부 프로그램을 돌리지 못하게 막는다. 빈 값은 "실행할 명령 없음"이라 실행하지 않고 실패로 끝난다.
  ["commit.gpgsign", "false"],
  ["tag.gpgSign", "false"],
  ["diff.external", ""],
  ["core.sshCommand", ""],
  ["credential.helper", ""],
  ["core.askPass", ""],
  ["core.alternateRefsCommand", ""],
  ["core.editor", "true"], // 빈 값은 편집기를 못 찾아 커밋이 실패하므로, 아무것도 안 하고 성공하는 명령으로 바꾼다.
  ["core.pager", "cat"],
  // 서명 검증은 gpg 프로그램을 실행하므로 끄고, 프로그램 경로도 실행할 수 없는 값으로 덮는다.
  ["log.showSignature", "false"],
  ["gpg.program", "/dev/null"],
  ["gpg.ssh.program", "/dev/null"],
  ["gpg.x509.program", "/dev/null"],
];

/** 허브 비밀을 뺀 환경에 보호 설정을 실어 돌려준다. git -c는 이름에 =가 든 필터를 못 비우므로 환경변수 쌍(git 2.31 이상)을 쓴다. */
function guardEnv(extra: [string, string][] = []): NodeJS.ProcessEnv {
  const env = modelEnv();
  const pairs = [...GUARD_PAIRS, ...extra];
  env.GIT_ALLOW_PROTOCOL = "none"; // 저장소 설정의 protocol.<이름>.allow보다 우선한다. 지연 가져오기와 원격 도우미를 막는다.
  env.GIT_CONFIG_COUNT = String(pairs.length);
  pairs.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${i}`] = k; env[`GIT_CONFIG_VALUE_${i}`] = v; });
  return env;
}

const FILTER_LIST_ARGS = ["config", "--includes", "--show-scope", "--name-only", "--null", "--list"];

/** 필터 목록 출력에서 비울 필터 설정을 뽑아 보호 환경을 만든다. 보호가 실제로 먹지 않으면(옛 git) 던진다. */
function guardedEnvFrom(stdout: Buffer): NodeJS.ProcessEnv {
  const f = new TextDecoder("utf-8", { fatal: true }).decode(stdout).split("\0").filter(Boolean);
  let guarded = false;
  const pairs: [string, string][] = [];
  for (let i = 0; i + 1 < f.length; i += 2) {
    const [scope, key] = [f[i], f[i + 1]];
    // 저장소 설정의 diff 드라이버(textconv·command)도 외부 프로그램을 돌리므로 범위와 무관하게 비운다.
    if (key.startsWith("diff.") && /\.(textconv|command)$/i.test(key) && key.split(".").length > 2) pairs.push([key, ""]);
    if (key !== "aether.guard" && !key.startsWith("filter.")) continue; // 정규식 대신 전체 목록에서 거른다(UTF-8이 아닌 이름을 놓치지 않으려고)
    if (scope === "command" && key === "aether.guard") guarded = true;
    if (!key.startsWith("filter.")) continue;
    if (scope === "global" || scope === "system") continue; // 사용자가 직접 켠 lfs 같은 필터는 둔다
    const name = key.split(".").slice(1, -1).join(".");
    for (const k of ["clean", "smudge", "process"]) pairs.push([`filter.${name}.${k}`, ""]);
  }
  if (!guarded) throw new Error("git environment config not applied");
  return guardEnv(pairs);
}

/** cwd 기준으로 폴더의 필터 설정을 읽어, 그 필터를 비운 보호 환경을 만든다. */
function gitEnv(cwd: string): NodeJS.ProcessEnv {
  const listed = gitBytes(FILTER_LIST_ARGS, cwd, guardEnv(), { timeout: 15_000 });
  if (listed.status !== 0) throw new Error("git config failed");
  return guardedEnvFrom(listed.stdout);
}

/** 바이트 그대로 받는 git 실행. 실행 자체의 실패(없음·시간 초과·버퍼 초과)는 던진다. */
function gitBytes(args: string[], cwd: string, env: NodeJS.ProcessEnv, opts: { input?: string | Buffer; maxBuffer?: number; timeout?: number } = {}) {
  const r = spawnSync(gitBin(), args, { cwd, env, input: opts.input, maxBuffer: opts.maxBuffer, timeout: opts.timeout ?? 60_000 });
  if (r.error) throw r.error;
  return r;
}

/** gitEnv의 비동기판. 읽기 경로(목록)가 이벤트 루프를 막지 않게 한다. git을 부르는 다른 프로그램(gh)에 줄 때도 쓴다. */
export async function gitEnvAsync(cwd: string): Promise<NodeJS.ProcessEnv> {
  const { stdout } = await execFileP(gitBin(), FILTER_LIST_ARGS, { cwd, timeout: 15_000, env: guardEnv(), encoding: "buffer" });
  return guardedEnvFrom(stdout);
}

/**
 * 보호 환경(훅·fsmonitor·필터 차단)에서 git을 돌리는 비동기 실행기. 필터 목록은 한 번만 읽어 재사용한다.
 * 인자는 배열로만 받고, 경로가 옵션으로 읽히지 않게 --literal-pathspecs를 앞에 붙인다. 실패하면 던진다(error.code가 종료 코드).
 */
export async function guardedGitRunner(cwd: string) {
  const env = await gitEnvAsync(cwd);
  return async (args: string[], opts: { timeout?: number; maxBuffer?: number } = {}): Promise<string> =>
    (await execFileP(gitBin(), ["--literal-pathspecs", ...args], { cwd, encoding: "utf8", timeout: opts.timeout ?? 8_000, env, maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024 })).stdout;
}

/** guardedGitRunner와 같지만 출력을 바이트 그대로 돌려준다(파일 내용을 읽을 때). */
export async function guardedGitBytes(cwd: string) {
  const env = await gitEnvAsync(cwd);
  return async (args: string[]): Promise<Buffer> =>
    (await execFileP(gitBin(), args, { cwd, encoding: "buffer", timeout: 60_000, env, maxBuffer: 256 * 1024 * 1024 })).stdout;
}

/** push할 때만 사용자 설정을 그대로 쓰는 인증 항목. */
const PUSH_AUTH_KEYS = new Set(["core.sshCommand", "credential.helper", "core.askPass"]);
/** 저장소 안의 설정이 정하면 push를 거절하는 항목. 프로그램을 실행하거나 사용자의 인증 정보를 가로챌 수 있다. */
const PUSH_LOCAL_DENY = /^(core\.(sshcommand|askpass|gitproxy)|credential\.(.*\.)?helper|http\.(.*\.)?(proxy|sslverify|sslcainfo|sslcapath|curloptresolve)|remote\..*\.(proxy|receivepack|vcs))$/i;

/**
 * push 전용 실행기. 훅, 필터, 외부 diff, 서명은 계속 막고, 원격 접속(https, ssh)과 사용자 전역 설정의 인증만 푼다.
 * 저장소 설정이 인증이나 접속 경로를 바꿔 놓았으면 null이다. 로컬 경로 원격은 시험에서만 환경변수로 연다.
 */
export async function pushGitRunner(cwd: string) {
  const { stdout } = await execFileP(gitBin(), FILTER_LIST_ARGS, { cwd, timeout: 15_000, env: guardEnv(), encoding: "buffer" });
  const env = guardedEnvFrom(stdout);
  const fields = stdout.toString("utf8").split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if ((fields[i] === "local" || fields[i] === "worktree") && PUSH_LOCAL_DENY.test(fields[i + 1])) return null;
  }
  for (let i = 0; i < Number(env.GIT_CONFIG_COUNT); i++) {
    if (!PUSH_AUTH_KEYS.has(env[`GIT_CONFIG_KEY_${i}`] ?? "")) continue;
    // 번호가 비면 git이 오류를 내므로 덮어쓰기만 없앤다.
    env[`GIT_CONFIG_KEY_${i}`] = "aether.guard";
    env[`GIT_CONFIG_VALUE_${i}`] = "1";
  }
  env.GIT_ALLOW_PROTOCOL = process.env.AETHER_TEST_FILE_PUSH === "1" ? "https:ssh:file" : "https:ssh";
  env.GIT_TERMINAL_PROMPT = "0"; // 답할 사람이 없는 터미널 질문에서 멈추지 않게 한다
  env.LC_ALL = "C"; // 거절 이유를 글로 가리려고 문구를 고정한다
  return async (args: string[]): Promise<string> =>
    (await execFileP(gitBin(), args, { cwd, encoding: "utf8", timeout: 120_000, env, maxBuffer: 16 * 1024 * 1024 })).stdout;
}

// configCwd: 조건부 include는 위치에 따라 달라지므로 필터가 실제로 도는 폴더 기준으로 목록을 읽는다.
function git(args: string[], cwd: string, configCwd = cwd): string {
  return execFileSync(gitBin(), args, { cwd, encoding: "utf8", timeout: 60_000, env: gitEnv(configCwd) }).trim();
}

/** git 저장소 상태. git 프로그램이 없는 것(no_git)과 저장소가 아닌 것(not_repo)을 구분한다. */
function gitRepoState(cwd: string): "repo" | "not_repo" | "no_git" {
  try {
    execFileSync(gitBin(), ["rev-parse", "--is-inside-work-tree"], { cwd, encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "ignore"], env: guardEnv() });
    return "repo";
  } catch (error) {
    // Git 저장소 여부를 탐지하는 정상 경로다.
    return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? "no_git" : "not_repo";
  }
}

export function isGitRepo(cwd: string): boolean {
  return gitRepoState(cwd) === "repo";
}

/** 작업 폴더의 현재 HEAD 커밋 해시. git이 없거나 저장소가 아니거나 첫 커밋 전이거나 시간을 넘기면 undefined. */
export function folderHeadCommit(cwd: string, timeoutMs = 5_000): string | undefined {
  try {
    const r = spawnSync(gitBin(), ["rev-parse", "--verify", "HEAD^{commit}"], {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "ignore"],
      env: guardEnv(),
    });
    if (r.error || r.status !== 0) return undefined;
    const hash = (r.stdout ?? "").trim();
    return /^[0-9a-f]{40,64}$/i.test(hash) ? hash : undefined;
  } catch {
    return undefined;
  }
}

/** isGitRepo의 비동기판. 폴더 목록 응답이 이벤트 루프를 막지 않게 한다. */
export async function isGitRepoAsync(cwd: string): Promise<boolean> {
  try {
    await execFileP(gitBin(), ["rev-parse", "--is-inside-work-tree"], { cwd, timeout: 15_000, env: guardEnv() });
    return true;
  } catch {
    // Git 저장소 여부를 탐지하는 정상 경로다.
    return false;
  }
}

/** 변경 목록. null은 확인에 실패했다는 뜻이다. 호출하는 쪽이 막는 쪽으로 처리한다. */
function porcelain(cwd: string): string | null {
  try {
    const status = git(["status", "--porcelain", "--ignore-submodules=dirty"], cwd);
    failures.clear(`status:${cwd}`);
    return status;
  } catch (error) {
    failures.report(error, { component: "session", operation: "session.workspace.inspect", severity: "warning" }, `status:${cwd}`);
    return null;
  }
}

/** porcelain의 비동기판. 실패 기록 키와 의미는 같다. */
async function porcelainAsync(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileP(gitBin(), ["status", "--porcelain", "--ignore-submodules=dirty"], { cwd, encoding: "utf8", timeout: 60_000, env: await gitEnvAsync(cwd) });
    failures.clear(`status:${cwd}`);
    return stdout.trim();
  } catch (error) {
    failures.report(error, { component: "session", operation: "session.workspace.inspect", severity: "warning" }, `status:${cwd}`);
    return null;
  }
}

/** 폴더의 커밋 안 된 변경 줄들. git 저장소가 아니거나 확인에 실패하면 null이다(넘기기 인계서가 쓴다). */
export function folderUncommittedChanges(cwd: string): string[] | null {
  if (!isGitRepo(cwd)) return null;
  const status = porcelain(cwd);
  return status === null ? null : status.split("\n").map((l) => l.trim()).filter(Boolean);
}

/** 작업 검토함이 쓰는 폴더의 저장소 상태. dirty는 커밋 안 된 변경의 절대 경로(새 폴더는 끝에 `/`), ignored는 files 중 무시된 파일(확인 못 하면 null). */
export type FolderReviewState = { root: string; dirty: string[]; ignored: Set<string> | null; /** 지워졌거나 이름이 바뀐 파일의 옛 절대 경로. */ deleted: string[] };

/**
 * 폴더의 커밋 안 된 변경과 files의 무시 여부를 읽는다. 저장소가 아니거나 확인에 실패하면 null이다.
 * 상태는 `-z`로 받아 한글·공백 경로의 따옴표 처리를 피하고, 이름 바뀜은 새 경로와 옛 경로를 모두 넣는다.
 * files는 절대 경로여야 하고 저장소 밖 경로는 무시 검사에서 뺀다.
 */
export async function folderReviewStateAsync(cwd: string, files: readonly string[]): Promise<FolderReviewState | null> {
  if (!(await isGitRepoAsync(cwd))) return null;
  try {
    const env = await gitEnvAsync(cwd);
    const out = (args: string[]) => execFileP(gitBin(), args, { cwd, encoding: "utf8", timeout: 60_000, env, maxBuffer: 16 * 1024 * 1024 });
    const root = (await out(["rev-parse", "--show-toplevel"])).stdout.trim();
    const status = (await out(["status", "--porcelain=v1", "-z", "--ignore-submodules=dirty"])).stdout.split("\0");
    failures.clear(`status:${cwd}`);
    const dirty: string[] = [];
    const deleted: string[] = [];
    for (let i = 0; i < status.length; i++) {
      const entry = status[i];
      if (entry.length < 4) continue;
      const here = path.join(root, entry.slice(3)); // join은 끝의 /를 보존한다
      dirty.push(here);
      if (entry[0] === "D" || entry[1] === "D") deleted.push(here);
      if (entry[0] === "R" || entry[0] === "C" || entry[1] === "R" || entry[1] === "C") {
        i += 1; // 이름 바뀜·복사는 다음 칸이 옛 경로다
        if (status[i]) {
          const old = path.join(root, status[i]);
          dirty.push(old);
          if (entry[0] === "R" || entry[1] === "R") deleted.push(old);
        }
      }
    }
    const inside = files.filter((f) => f.startsWith(root + path.sep));
    return { root, dirty, deleted, ignored: inside.length ? await ignoredAmong(cwd, env, inside) : new Set() };
  } catch (error) {
    failures.report(error, { component: "session", operation: "session.workspace.inspect", severity: "warning" }, `status:${cwd}`);
    return null;
  }
}

export type FolderGrepResult = { hits: Map<string, { path: string; line: number; text: string }[]>; incomplete: boolean };

const GREP_MAX_BYTES = 2 * 1024 * 1024;
const GREP_PER_NAME = 5;
const GREP_MAX_NAMES = 20;
const GREP_LINE_MAX = 200;

/**
 * 폴더에서 낱말(고정 글자, 낱말 경계)이 나오는 줄을 찾는다. 추적 파일과 추적 안 된 파일을 보고 .gitignore 대상은 보지 않는다.
 * 이름마다 GREP_PER_NAME곳, 이름은 GREP_MAX_NAMES개까지만 남긴다. 시간(10초)·출력(2MB)이 넘으면 그때까지 받은 것만 쓰고 incomplete.
 * isSecret이 참인 경로는 뺀다. git 저장소가 아니거나 git 실행이 실패하면 null이다. 낱말은 인자 배열로 넘겨 셸을 거치지 않는다.
 */
export async function folderGrepAsync(cwd: string, words: readonly string[], isSecret: (rel: string) => boolean): Promise<FolderGrepResult | null> {
  const names = [...new Set(words)].slice(0, GREP_MAX_NAMES);
  if (!names.length || !(await isGitRepoAsync(cwd))) return null;
  let stdout = "";
  let incomplete = false;
  try {
    const env = await gitEnvAsync(cwd);
    const args = ["grep", "--null", "-n", "-I", "-w", "-F", "--untracked", "--no-color", ...names.flatMap((w) => ["-e", w])];
    stdout = (await execFileP(gitBin(), args, { cwd, encoding: "utf8", timeout: 10_000, env, maxBuffer: GREP_MAX_BYTES })).stdout;
  } catch (error) {
    const e = error as { code?: unknown; killed?: boolean; stdout?: string };
    if (e.code === 1 && !e.stdout) return { hits: new Map(), incomplete: false }; // 일치 없음
    if (e.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && !e.killed) {
      failures.report(error, { component: "session", operation: "session.workspace.grep", severity: "warning" }, `grep:${cwd}`);
      return null;
    }
    incomplete = true;
    stdout = e.stdout ?? "";
  }
  const hits = new Map<string, { path: string; line: number; text: string }[]>();
  const re = new Map(names.map((n) => [n, new RegExp(`(^|[^\\w])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\w])`)]));
  for (const row of stdout.split("\n")) {
    const [rel, line, ...rest] = row.split("\0");
    if (!rel || !line || isSecret(rel)) continue;
    const text = rest.join("\0");
    for (const [n, r] of re) {
      const list = hits.get(n) ?? [];
      if (list.length >= GREP_PER_NAME || !r.test(text)) continue;
      list.push({ path: rel, line: Number(line), text: text.trim().slice(0, GREP_LINE_MAX) });
      hits.set(n, list);
    }
  }
  return { hits, incomplete };
}

/**
 * 작업 폴더 안의 파일 목록(추적 + 추적 안 된 것, .gitignore 대상 제외). cwd 기준 상대 경로, 저장소가 아니거나 실패하면 null.
 * cwd가 저장소 안쪽 폴더이면 git이 그 폴더 아래만 상대 경로로 답한다.
 */
export async function folderFileListAsync(cwd: string): Promise<string[] | null> {
  if (!(await isGitRepoAsync(cwd))) return null;
  try {
    const env = await gitEnvAsync(cwd);
    const { stdout } = await execFileP(gitBin(), ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd, encoding: "utf8", timeout: 10_000, env, maxBuffer: 32 * 1024 * 1024 });
    return [...new Set(stdout.split("\0").filter(Boolean))]; // 추적 중이면서 수정·삭제된 파일이 겹쳐 나올 수 있다
  } catch (error) {
    failures.report(error, { component: "session", operation: "session.workspace.list", severity: "warning" }, `list:${cwd}`);
    return null;
  }
}

/** git check-ignore로 무시된 파일을 가린다. 무시된 것이 없으면 git이 1로 끝나므로 그것은 빈 결과다. 그 밖의 실패는 null. */
function ignoredAmong(cwd: string, env: NodeJS.ProcessEnv, files: readonly string[]): Promise<Set<string> | null> {
  return new Promise((resolve) => {
    const child = execFile(gitBin(), ["check-ignore", "-z", "--stdin"], { cwd, env, encoding: "utf8", timeout: 30_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      const code = (error as { code?: unknown } | null)?.code;
      if (!error || code === 1) resolve(new Set(String(stdout).split("\0").filter(Boolean)));
      else resolve(null);
    });
    child.stdin?.on("error", () => { /* 실패는 콜백이 알린다 */ });
    child.stdin?.end(files.map((f) => f + "\0").join(""));
  });
}

/**
 * 파일 하나의 커밋 안 된 변경을 미리보기로 만든다(기록에 내용이 없을 때의 대체 수단). absPath는 실제 경로로 푼 절대 경로여야 한다.
 * 저장소 밖·무시된 파일·변경 없음·git 실패는 null이다.
 * 이미 커밋된 파일은 찾지 않는다 — 마지막 커밋이 이 세션의 것인지 알 수 없어 남의 변경을 보여 줄 수 있다.
 * 보호 환경에서 돌리고 외부 diff 프로그램과 textconv를 끈다. 추적하지 않는 새 파일은 git 없이 직접 읽는다.
 */
export async function folderFileDiffAsync(cwd: string, absPath: string): Promise<MutationPreview | null> {
  if (!(await isGitRepoAsync(cwd))) return null;
  try {
    const env = await gitEnvAsync(cwd);
    const run = (args: string[], maxBuffer = 1024 * 1024) =>
      execFileP(gitBin(), ["--literal-pathspecs", ...args], { cwd, encoding: "utf8", timeout: 10_000, env, maxBuffer });
    const root = (await run(["rev-parse", "--show-toplevel"])).stdout.trim();
    const inRepo = path.relative(root, absPath);
    if (!inRepo || inRepo.startsWith("..") || path.isAbsolute(inRepo)) return null;
    // 폴더나 비밀을 품은 폴더가 통째로 나오지 않게 한다. 삭제된 파일(없음)은 통과시킨다.
    if (fs.statSync(absPath, { throwIfNoEntry: false })?.isDirectory()) return null;
    const realCwd = fs.realpathSync.native(cwd);
    const rel = path.relative(realCwd, absPath);
    const tracked = await run(["ls-files", "--error-unmatch", "--", absPath]).then(() => true, () => false);
    if (tracked) {
      let out: string;
      let truncated = false;
      try {
        out = (await run(["diff", "--no-ext-diff", "--no-textconv", "--no-color", "HEAD", "--", absPath], config.diffMaxBytes)).stdout;
      } catch (error) {
        if ((error as { code?: unknown }).code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw error;
        out = "";
        truncated = true;
      }
      failures.clear(`diff:${cwd}`);
      if (truncated) return { kind: "edit", path: rel, truncated: true };
      const { hunks, inexact } = parseUnifiedDiff(out);
      if (hunks.length) return { kind: "edit", path: rel, hunks, ...(inexact ? { inexact: true } : {}), ...countLines(hunks) };
      return /^Binary files /m.test(out) ? { kind: "edit", path: rel, binary: true } : null;
    }
    if ((await ignoredAmong(cwd, env, [absPath]))?.has(absPath) !== false) return null; // 무시된 파일이거나 확인 실패
    const b = readBefore(resolveFileUnderCwd(realCwd, absPath).real);
    if (b.binary) return { kind: "write", path: rel, binary: true, isCreate: true, totalBytes: b.totalBytes };
    if (b.before === null) return null;
    return { kind: "write", path: rel, isCreate: true, truncated: b.truncated, totalBytes: b.totalBytes, ...(b.truncated ? {} : patch(rel, "", b.before)) };
  } catch (error) {
    failures.report(error, { component: "session", operation: "session.workspace.inspect", severity: "warning" }, `diff:${cwd}`);
    return null;
  }
}

/** 연결 작업 복사본인가. 원 저장소(.git 디렉터리)는 해당하지 않는다. */
export function isLinkedWorktree(cwd: string): boolean {
  try {
    const marker = path.join(cwd, ".git");
    return fs.existsSync(marker) && fs.statSync(marker).isFile();
  } catch (error) {
    if (!isManagedWorkspacePath(cwd) && ((error as NodeJS.ErrnoException)?.code === "EACCES" || (error as NodeJS.ErrnoException)?.code === "EPERM")) classifyError(error as Error, "user_action");
    failures.file(error, { component: "session", operation: "session.workspace.stat", severity: "warning" }, path.join(cwd, ".git"));
    return false;
  }
}

function samePath(a: string, b: string): boolean {
  let target = a;
  try {
    const real = fs.realpathSync(a);
    target = b;
    return real === fs.realpathSync(b);
  } catch (error) {
    if (!isManagedWorkspacePath(target) && ((error as NodeJS.ErrnoException)?.code === "EACCES" || (error as NodeJS.ErrnoException)?.code === "EPERM")) classifyError(error as Error, "user_action");
    failures.file(error, { component: "session", operation: "session.workspace.stat", severity: "warning" }, target);
    return false;
  }
}

/** 복사본에 원 폴더로 아직 옮기지 않은 변경(커밋한 것 포함)이 있는지. git 명령 이름은 밖으로 나가지 않는다. */
export async function workspaceCopyState(cwd: string, workspaceSource: string): Promise<{ needsApply: boolean; applyBlocked: boolean }> {
  const copyReady = isolatedWorkspaceExists(cwd) && isLinkedWorktree(cwd) && !samePath(cwd, workspaceSource);
  let needsApply = copyReady;
  if (copyReady) {
    try {
      needsApply = (await runStepsAsync(planApply(cwd, workspaceSource))).todo.length > 0;
      failures.clear(`plan:${cwd}`);
    } catch (error) {
      // 상태를 모르면 변경이 있다고 본다. 모르면 막는 쪽이 안전하다.
      failures.report(error, { component: "session", operation: "session.workspace.inspect", severity: "warning" }, `plan:${cwd}`);
    }
  }
  return {
    needsApply,
    applyBlocked: fs.existsSync(workspaceSource) && ((await porcelainAsync(workspaceSource))?.length ?? 1) > 0,
  };
}

/** 작업 이름에서 git 브랜치 이름을 만든다. 세션 id 조각으로 겹치지 않게 한다. */
export function branchNameForWork(sessionId: string, name?: string): string {
  const short = sessionId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) || "work";
  const slug = (name ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}_-]+/gu, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return `aether/${slug || "work"}-${short}`;
}

/** 시작점으로 고른 브랜치나 커밋을 커밋 번호로 바꾼다. 로컬 브랜치를 먼저 찾는다. 이름이 잘못됐거나 없으면 던진다. */
function resolveBaseRef(sourceCwd: string, baseRef: string): string {
  try {
    // 브랜치 이름으로 쓸 수 있는 글자만 받아 `HEAD~1`이나 `@{-1}` 같은 표기와 옵션을 거른다. 커밋 번호도 이 검사를 통과한다.
    if (git(["check-ref-format", "--branch", baseRef], sourceCwd) !== baseRef) throw new Error("base ref");
    for (const ref of [`refs/heads/${baseRef}`, baseRef]) {
      try { return git(["rev-parse", "--verify", "-q", "--end-of-options", `${ref}^{commit}`], sourceCwd); } catch { /* 다음 후보 */ }
    }
  } catch { /* 아래에서 같은 문구로 던진다 */ }
  throw new WorkspaceCopyError(st("notice.workspace.baseInvalid"));
}

/** 작업 복사본을 만든다. baseRef를 주면 그 브랜치나 커밋에서, 없으면 원 폴더의 HEAD에서 갈라진다. */
export function prepareIsolatedWorkspace(sourceCwd: string, sessionId: string, name?: string, opts?: { baseRef?: string }): IsolatedWorkspace {
  const repo = gitRepoState(sourceCwd);
  if (repo === "no_git") throw new WorkspaceCopyError(st("notice.workspace.gitMissing"));
  if (repo === "not_repo") throw new WorkspaceCopyError(st("notice.workspace.notGit"));
  const base = opts?.baseRef === undefined ? undefined : resolveBaseRef(sourceCwd, opts.baseRef);
  const dest = isolatedPath(sessionId);
  if (fs.existsSync(dest)) throw new Error(st("notice.workspace.createFailed"));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const branch = branchNameForWork(sessionId, name);
  try {
    let hasHead = true;
    try { git(["rev-parse", "--verify", "-q", "HEAD"], sourceCwd); } catch { hasHead = false; }
    if (hasHead) {
      // 이름이 아니라 커밋 번호를 넘겨, 고른 브랜치가 새 브랜치의 업스트림으로 이어지지 않게 한다.
      git(["worktree", "add", "--no-checkout", "-b", branch, dest, ...(base ? [base] : [])], sourceCwd);
      git(["reset", "--hard", "-q", "--no-recurse-submodules"], dest); // 체크아웃은 새 복사본 기준의 필터 목록으로 한다
    } else {
      git(["worktree", "add", "-b", branch, dest], sourceCwd); // 커밋이 없으면 --no-checkout과 --orphan이 충돌한다. 체크아웃할 파일도 없다.
    }
    writeCopyMemo(dest, { created: folderHeadCommit(dest) });
  } catch (e) {
    try { git(["worktree", "remove", "--force", dest], sourceCwd); git(["branch", "-D", branch], sourceCwd); } catch { /* 첫 명령이 실패했으면 치울 것이 없다 */ }
    throw new Error(st("notice.workspace.createFailed") + `: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
  }
  return { cwd: fs.realpathSync(dest), workspaceSource: sourceCwd };
}

const APPLY_LIST_MAX = 64 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true }); // UTF-8이 아닌 이름은 조용히 건너뛰지 않고 반영을 멈춘다

/** git이 내놓은 상대 경로를 구간으로 나눈다. 윈도우에서는 \\도 구분자로 본다(가짜 색인의 .git\\config 같은 경로를 놓치지 않으려고). */
export function splitListedPath(rel: string, win32 = process.platform === "win32"): string[] {
  return win32 ? rel.split(/[\\/]/) : rel.split("/");
}

const hasGitSegment = (p: string) => p.split(/[\\/]/).some((seg) => seg.toLowerCase() === ".git");

/** root부터 rel을 따라 내려가며 중간이 디렉터리가 아니거나(링크 포함) .git과 같은 항목이면 던진다. */
function assertPlainPath(root: string, rel: string, gitStat?: fs.Stats | undefined): void {
  const segs = splitListedPath(rel).filter(Boolean);
  let p = root;
  for (let i = 0; i < segs.length; i++) {
    p = path.join(p, segs[i]);
    const s = fs.lstatSync(p, { throwIfNoEntry: false });
    if (!s) return;
    if (gitStat && s.dev === gitStat.dev && s.ino === gitStat.ino) throw new Error(rel); // 윈도우의 git~1 같은 별칭까지 막는다
    if (i < segs.length - 1 && !s.isDirectory()) throw new Error(rel);
  }
}

/**
 * 복사본 옆(복사본 밖)에 두는 기록. created는 복사본을 만든 시점의 커밋이다.
 * applied는 마지막 반영 때의 지문 [복사본 내용, 원 폴더에 들어간 내용]이다. 합친 파일은 둘이 다르다.
 * 이것이 있어야 반영하고 커밋한 뒤 같은 줄을 또 고쳐도 충돌로 오해하지 않는다.
 */
type CopyMemo = { created?: string; applied?: Record<string, [string, string]> };
const copyMemoFile = (cwd: string) => `${path.resolve(cwd)}.aether-copy.json`;

function writeCopyMemo(cwd: string, memo: CopyMemo): void {
  const file = copyMemoFile(cwd);
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, JSON.stringify(memo), { flag: "wx", mode: 0o600 });
}

/** 기록이 없거나(옛 복사본) 깨졌으면 빈 기록이다. 그때는 두 폴더의 공통 조상 커밋만으로 비교한다. */
function readCopyMemo(cwd: string): CopyMemo {
  try {
    const raw = JSON.parse(fs.readFileSync(copyMemoFile(cwd), "utf8")) as CopyMemo;
    const applied = Object.entries(raw.applied ?? {}).filter(([, v]) => Array.isArray(v) && v.length === 2 && v.every((k) => /^(-|[flx][0-9a-f]{40,64})$/.test(k)));
    return { created: /^[0-9a-f]{40,64}$/.test(raw.created ?? "") ? raw.created : undefined, applied: Object.fromEntries(applied) };
  } catch {
    return {};
  }
}

/** 목록(비동기)과 반영(동기)이 같은 판단을 쓰도록, 계산은 git 호출을 내놓는 제너레이터로 한 번만 적는다. */
type GitCall = { args: string[]; cwd: string; env: NodeJS.ProcessEnv; input?: string | Buffer };
type GitSteps<T> = Generator<GitCall, T, { status: number | null; stdout: Buffer }>;

function runStepsSync<T>(steps: GitSteps<T>): T {
  let r = steps.next();
  while (!r.done) r = steps.next(gitBytes(r.value.args, r.value.cwd, r.value.env, { input: r.value.input, maxBuffer: APPLY_LIST_MAX }));
  return r.value;
}

async function runStepsAsync<T>(steps: GitSteps<T>): Promise<T> {
  let r = steps.next();
  while (!r.done) {
    const { args, cwd, env, input } = r.value;
    const ran = new Promise<{ status: number | null; stdout: Buffer }>((resolve, reject) => {
      const child = execFile(gitBin(), args, { cwd, env, encoding: "buffer", timeout: 60_000, maxBuffer: APPLY_LIST_MAX }, (error, stdout) => {
        const code = (error as { code?: unknown } | null)?.code;
        if (!error) resolve({ status: 0, stdout });
        else if (typeof code === "number") resolve({ status: code, stdout });
        else reject(error);
      });
      child.stdin?.on("error", () => { /* 실패는 콜백이 알린다 */ });
      child.stdin?.end(input ?? "");
    });
    // 실패를 안쪽에 던져야 그쪽 finally가 임시 폴더를 지운다.
    r = await ran.then((out) => steps.next(out), (error) => steps.throw(error));
  }
  return r.value;
}

function* step(call: GitCall, ok: number[] = [0]): GitSteps<{ status: number | null; text: string }> {
  const r = yield call;
  if (r.status === null || !ok.includes(r.status)) throw new Error(`git ${call.args[0]} failed`);
  return { status: r.status, text: utf8.decode(r.stdout) };
}

function* envSteps(cwd: string): GitSteps<NodeJS.ProcessEnv> {
  const listed = yield { args: FILTER_LIST_ARGS, cwd, env: guardEnv() };
  if (listed.status !== 0) throw new Error("git config failed");
  return guardedEnvFrom(listed.stdout);
}

/** 파일 하나의 상태. mode가 ""이면 실행 권한을 모른다(실행 비트가 없는 파일 시스템). oid가 ""이면 폴더나 특수 파일이라 옮길 수 없다. */
type FileState = { mode: string; oid: string };
type FileChange = { base: FileState | null; now: FileState | null; /** git이 추적하는 파일인가. */ tracked?: boolean };
const isLink = (s: FileState) => s.mode === "120000";
const isRegular = (s: FileState | null): s is FileState => !!s && !!s.oid && !isLink(s) && s.mode !== "160000";
const stateKey = (s: FileState | null) => (s ? (isLink(s) ? "l" : s.mode === "100755" ? "x" : "f") + s.oid : "-");
const fromKey = (key: string): FileState | null => (key === "-" ? null : { mode: { l: "120000", x: "100755", f: "100644" }[key[0]]!, oid: key.slice(1) });

function sameState(a: FileState | null, b: FileState | null): boolean {
  if (!a || !b) return a === b;
  return a.oid !== "" && a.oid === b.oid && isLink(a) === isLink(b) && (a.mode === b.mode || !a.mode || !b.mode);
}

const hashed = new Map<string, { sig: string; oid: string }>(); // 목록을 새로 고칠 때마다 큰 파일을 다시 읽지 않게 한다

/**
 * 작업 트리(root)가 base와 다른 경로들. 커밋한 것, 안 한 것, 추적 안 된 새 파일을 모두 본다.
 * only가 있으면 그 경로만 보고, others(상대쪽 변경)의 경로는 git이 바뀌지 않았다고 해도 디스크를 직접 읽는다. git이 숨긴 수정(skip-worktree 등)을 덮지 않기 위해서다.
 */
function* changesSince(root: string, cwd: string, env: NodeJS.ProcessEnv, base: string, only?: Set<string>, others?: Map<string, FileChange>): GitSteps<Map<string, FileChange>> {
  const out = new Map<string, FileChange>();
  const wanted = (rel: string) => {
    const segs = splitListedPath(rel);
    if (segs.includes("..")) throw new Error(rel); // 복사본 .git이 가짜 gitdir로 바뀌었으면 색인 내용도 믿을 수 없다
    return !segs.some((seg) => seg.toLowerCase() === ".git") && (!only || only.has(rel));
  };
  // git diff와 달리 diff-index는 파일 내용을 열지 않아, 추적 파일이 FIFO로 바뀌어 있어도 멈추지 않는다.
  const raw = (yield* step({ args: ["diff-index", "--raw", "-z", "--no-renames", "--no-abbrev", "--ignore-submodules=dirty", base, "--"], cwd, env })).text.split("\0");
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [baseMode, mode, baseOid, oid, status] = raw[i].slice(1).split(" ");
    if (!wanted(raw[i + 1]) || (status === "U" && out.has(raw[i + 1]))) continue;
    out.set(raw[i + 1], { base: /^0+$/.test(baseMode) ? null : { mode: baseMode, oid: baseOid }, now: { mode: /^0+$/.test(mode) ? "" : mode, oid: /^0+$/.test(oid) ? "" : oid }, tracked: !/^0+$/.test(mode) });
  }
  const untracked = (yield* step({ args: ["ls-files", "-z", "-o", "--exclude-standard", "--full-name"], cwd, env })).text.split("\0");
  for (const rel of untracked) if (rel && wanted(rel) && !out.has(rel)) out.set(rel, { base: null, now: { mode: "", oid: "" } });

  for (const [rel, { base: before }] of others ?? []) if (!out.has(rel)) out.set(rel, { base: before, now: { mode: before?.mode ?? "", oid: "" } });

  const realRoot = out.size ? fs.realpathSync.native(root) : root;
  let fileMode: boolean | undefined;
  const toHash: { rel: string; before: FileState | null; now: FileState; sig: string }[] = [];
  for (const [rel, change] of out) {
    let s: fs.Stats | undefined;
    try { assertPlainPath(root, rel); s = fs.lstatSync(path.join(root, rel), { throwIfNoEntry: false }); } catch { /* 중간이 링크나 파일로 바뀌었으면 이 경로의 파일은 없는 것이다 */ }
    const now = change.now as FileState;
    if (s?.isFile()) {
      // 대소문자를 가리지 않는 디스크에서 a.txt를 A.txt로 바꾸면 옛 이름으로도 파일이 열린다. 새 이름이 따로 잡혔으면 옛 이름은 없는 것이다.
      const real = path.relative(realRoot, fs.realpathSync.native(path.join(root, rel))).split(path.sep).join("/").normalize("NFC");
      if (real !== rel.normalize("NFC") && out.has(real)) s = undefined;
    }
    if (!s) change.now = null;
    else if (s.isSymbolicLink()) {
      const target = Buffer.from(fs.readlinkSync(path.join(root, rel)));
      change.now = { mode: "120000", oid: createHash(base.length === 64 ? "sha256" : "sha1").update(`blob ${target.length}\0`).update(target).digest("hex") };
    } else if (!s.isFile()) change.now = { mode: "", oid: "" };
    else {
      if (!now.mode.startsWith("100")) {
        fileMode ??= process.platform !== "win32" && (yield* step({ args: ["config", "--type=bool", "--get", "core.fileMode"], cwd, env }, [0, 1])).text.trim() !== "false";
        Object.assign(now, { mode: !fileMode ? "" : s.mode & 0o100 ? "100755" : "100644", oid: "" });
      }
      const sig = `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}:${change.base?.oid}`;
      const known = hashed.get(path.join(root, rel));
      if (!now.oid && known?.sig === sig) now.oid = known.oid;
      if (!now.oid) toHash.push({ rel, before: change.base, now, sig });
    }
  }
  if (toHash.length) {
    // 이름에 줄바꿈이 있어도 되게 git의 따옴표 표기로 넘긴다.
    const hash = function* (files: typeof toHash, ...opts: string[]): GitSteps<string[]> {
      const input = files.map(({ rel }) => `"${rel.replace(/["\\]/g, "\\$&").replace(/\n/g, "\\n")}"\n`).join("");
      return (yield* step({ args: ["hash-object", ...opts, "--stdin-paths"], cwd: root, env, input })).text.split("\n");
    };
    const oids = yield* hash(toHash);
    // CRLF로 커밋된 파일은 줄바꿈 변환을 켜도 git이 변환하지 않는데 hash-object는 변환한다. 그런 파일은 변환 없이 센다.
    const changed = toHash.flatMap((f, i) => (isRegular(f.before) && f.before.oid !== oids[i] ? [{ ...f, i }] : []));
    const raws = changed.length ? yield* hash(changed, "--no-filters") : [];
    for (const [n, { before, i }] of changed.entries()) {
      if (raws[n] === oids[i]) continue;
      const blob = yield { args: ["cat-file", "blob", before!.oid], cwd: root, env };
      if (blob.status === 0 && blob.stdout.includes("\r\n")) oids[i] = raws[n];
    }
    if (hashed.size > 50_000) hashed.clear(); // 오래 켜진 서버에서 끝없이 커지지 않게 한다
    toHash.forEach(({ rel, now, sig }, i) => {
      now.oid = oids[i];
      hashed.set(path.join(root, rel), { sig, oid: oids[i] });
    });
  }
  for (const [rel, { base: before, now }] of out) if (sameState(before, now)) out.delete(rel);
  return out;
}

/** merge가 있으면 원 폴더도 바꾼 파일이라 합쳐야 한다. merge.base는 갈라지기 전 상태다. blocked는 원 폴더가 무시하는 경로라 옮기지 않는 파일이다. undo는 반영했던 변경을 복사본에서 되돌린 것이라, 복사본을 버려도 잃는 내용이 없다. landed는 이 파일을 전에 한 번 반영했다는 뜻이다. */
type PlannedChange = { rel: string; undo: boolean; landed?: boolean; blocked?: boolean; now: FileState | null; merge?: { base: FileState | null; ours: FileState | null } };
type ApplyPlan = { root: string; /** root 기준으로 연 폴더의 위치. 연 폴더가 저장소 맨 위면 "". */ prefix: string; env: NodeJS.ProcessEnv; todo: PlannedChange[]; memo: CopyMemo; /** 복사본을 비교한 기준 커밋(커밋이 없으면 빈 트리). */ base: string };

/** 복사본이 실제로 바꾼 것 중 원 폴더에 아직 없는 것만 고른다. 아무것도 쓰지 않는다. */
function* planApply(cwd: string, workspaceSource: string): GitSteps<ApplyPlan> {
  const plain = guardEnv();
  const { created, applied = {} } = readCopyMemo(cwd);
  // 원 폴더가 저장소의 하위 폴더이면 git 경로는 저장소 맨 위 기준이다.
  const [prefix, up] = (yield* step({ args: ["rev-parse", "--show-prefix", "--show-cdup"], cwd: workspaceSource, env: plain })).text.split("\n");
  const root = up ? path.resolve(fs.realpathSync(workspaceSource), up) : workspaceSource;
  const heads: string[] = [];
  for (const dir of [cwd, workspaceSource]) heads.push((yield* step({ args: ["rev-parse", "--verify", "-q", "HEAD^{commit}"], cwd: dir, env: plain }, [0, 1])).text.trim());
  const [copyHead, sourceHead] = heads;
  let base = created ?? "";
  if (copyHead && sourceHead) {
    const mergeBase = function* (...commits: string[]): GitSteps<string> {
      return (yield* step({ args: ["merge-base", ...commits], cwd: workspaceSource, env: plain }, [0, 1])).text.trim();
    };
    const shared = yield* mergeBase(copyHead, sourceHead, ...(created ? [created] : []));
    // 만든 시점의 커밋과 비교한다. 복사본이 원 폴더의 더 새로운 커밋을 합쳤을 때만 그 커밋으로 옮긴다.
    if (!created || (shared && shared !== created && (yield* mergeBase(shared, created)) !== shared)) base = shared;
    else if (shared !== created) {
      // 공통 조상이 더 옛것이다. 자기 브랜치에서 출발 커밋을 고쳐 썼으면(amend) 만든 시점과 비교해야 지운 파일을 놓치지 않는다.
      // 복사본이 다른 브랜치로 옮겨 갔으면 그 브랜치에 없는 원 폴더의 커밋을 되돌리지 않게 공통 조상과 비교한다.
      const branch = (yield* step({ args: ["symbolic-ref", "-q", "HEAD"], cwd, env: plain }, [0, 1])).text;
      if (!branch.startsWith("refs/heads/aether/")) base = shared;
    }
  }
  const hasBase = base !== "";
  if (!hasBase) base = (yield* step({ args: ["hash-object", "-t", "tree", "--stdin"], cwd: workspaceSource, env: plain, input: "" })).text.trim(); // 커밋 없이 시작했으면 빈 트리와 비교한다

  const copy = yield* changesSince(cwd, cwd, yield* envSteps(cwd), base);
  const plan: ApplyPlan = { root, prefix, env: plain, todo: [], memo: { created, applied: {} }, base };
  const rels = [...new Set([...copy.keys(), ...Object.keys(applied)])];
  if (!rels.length) return plan;
  const env = plan.env = yield* envSteps(workspaceSource);
  // 무시 판정은 원 폴더 기준이다. 복사본의 .gitignore와 색인은 복사본 안의 모델이 바꿀 수 있어 쓰지 않는다.
  const ignored = new Set((yield* step({ args: ["check-ignore", "-z", "--stdin"], cwd: root, env, input: [...copy.keys()].map((r) => r + "\0").join("") }, [0, 1])).text.split("\0"));
  const source = yield* changesSince(root, workspaceSource, env, base, new Set(rels), copy);
  // 지난번에 반영한 내용이 원 폴더의 커밋 기록에 들어갔는지 찾는다. 필요할 때 한 번만 읽는다.
  let history: Set<string> | undefined;
  const sourceHad = function* (rel: string, key: string): GitSteps<boolean> {
    if (!sourceHead) return false;
    if (!history) {
      history = new Set();
      const log = (yield* step({ args: ["log", "--format=", "--raw", "-z", "--no-abbrev", "--no-renames", "-m", hasBase ? `${base}..${sourceHead}` : sourceHead], cwd: root, env })).text.split("\0");
      for (let i = 0; i + 1 < log.length; i++) {
        const m = /^\n?:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) /.exec(log[i]);
        if (m) history.add(`${stateKey(/^0+$/.test(m[1]) ? null : { mode: m[1], oid: m[2] })} ${log[++i]}`);
      }
    }
    return history.has(`${key} ${rel}`);
  };

  for (const rel of rels) {
    const ours = source.get(rel);
    const mine = copy.get(rel);
    if (ignored.has(rel)) {
      // 복사본이 일부러 추적한 파일이면 빠졌다는 사실을 남긴다.
      if (mine?.now && mine.tracked && !(ours && sameState(ours.now, mine.now))) plan.todo.push({ rel, undo: false, blocked: true, now: mine.now });
      continue;
    }
    if (!mine && !ours) continue;
    const before = (ours ?? mine)!.base;
    const now = mine ? mine.now : before; // 반영한 뒤 복사본에서 되돌린 파일은 기준점의 내용이다
    const [last, landed] = applied[rel] ?? [];
    // 지난번에 반영한 내용이 원 폴더에 남아 있는가. 사용자가 버렸으면 반영하지 않은 것으로 보고 기준점부터 다시 비교한다.
    const had = !!last && !!landed && !!ours && (stateKey(ours.now) === landed || (yield* sourceHad(rel, landed)));
    if (mine) plan.memo.applied![rel] = had && stateKey(now) === last ? [last, landed] : [stateKey(now), stateKey(now)];
    const change = { rel, undo: !mine, landed: had, now };
    if (!ours) plan.todo.push(change);
    else if (sameState(ours.now, now) || (had && stateKey(now) === last)) continue;
    else if (had && stateKey(ours.now) === last) plan.todo.push(change);
    else if (mine || had) plan.todo.push({ ...change, merge: { base: had ? fromKey(last) : before, ours: ours.now } });
  }
  return plan;
}

/** 복사본 하나의 반영 전 변경. files의 키는 저장소 맨 위 기준 경로, now가 null이면 삭제, mtime은 삭제면 0이다. */
export type CopyChanges = { cwd: string; base: string; /** 원 저장소 맨 위와 그곳의 보호 환경. 기준 내용을 꺼낼 때 쓴다. */ root: string; env: NodeJS.ProcessEnv; files: Map<string, { now: FileState | null; mtime: number; landed: boolean }> };

/** 복사본이 바꿨고 원 폴더에 아직 없는 것. 아무것도 쓰지 않는다. 복사본이 사라졌거나 읽지 못하면 던진다. */
export async function workspaceCopyChanges(cwd: string, workspaceSource: string): Promise<CopyChanges> {
  // 연결이 끊긴 폴더에서 git을 돌리면 상위 저장소를 읽으므로 먼저 거른다.
  if (!isolatedWorkspaceExists(cwd) || !isLinkedWorktree(cwd) || samePath(cwd, workspaceSource)) throw new Error("not a workspace copy");
  const plan = await runStepsAsync(planApply(cwd, workspaceSource));
  const files: CopyChanges["files"] = new Map();
  for (const { rel, blocked, now, landed } of plan.todo) {
    if (blocked) continue;
    files.set(rel, { now, landed: landed === true, mtime: now ? Math.floor(fs.lstatSync(path.join(cwd, rel), { throwIfNoEntry: false })?.mtimeMs ?? 0) : 0 });
  }
  return { cwd, base: plan.base, root: plan.root, env: plan.env, files };
}

const PREVIEW_MERGE_MAX = 5 * 1024 * 1024;

/** 가상 합치기에 쓸 복사본 파일 내용. 너무 크면 null이다. */
function readCopyFile(cwd: string, rel: string): Buffer | null {
  assertPlainPath(cwd, rel);
  const file = path.join(cwd, rel);
  const seen = fs.lstatSync(file);
  if (!seen.isFile()) throw new Error(rel);
  if (seen.size > PREVIEW_MERGE_MAX) return null;
  const fd = openChecked(file, seen, rel);
  try { return fs.readFileSync(fd); } finally { fs.closeSync(fd); }
}

/** 줄바꿈만 다른 것을 충돌로 보지 않게 LF로 맞춘다. 실제 반영도 git 저장 모양끼리 비교한다. */
const toLf = (data: Buffer) => (data.includes("\r\n") ? Buffer.from(data.toString("latin1").replaceAll("\r\n", "\n"), "latin1") : data);

function* copyConflictSteps(a: CopyChanges, b: CopyChanges, rel: string): GitSteps<boolean> {
  const x = a.files.get(rel)!;
  const y = b.files.get(rel)!;
  if (sameState(x.now, y.now)) return false; // 둘 다 삭제했거나 결과가 같다
  if (!isRegular(x.now) || !isRegular(y.now)) return true;
  let base = a.base;
  if (a.base !== b.base) {
    // 전에 반영한 변경은 상대의 기준 커밋에 이미 들어 있을 수 있다. 공통 조상과 비교하면 되돌린 것을 못 보고, 이어 고친 것을 충돌로 오해한다.
    if (x.landed !== y.landed) base = x.landed ? b.base : a.base;
    else base = (yield { args: ["merge-base", a.base, b.base], cwd: a.root, env: a.env }).stdout.toString().trim();
  }
  const before = base ? yield { args: ["cat-file", "--filters", `${base}:${rel}`], cwd: a.root, env: a.env } : undefined;
  if (before?.status !== 0) return true; // 기준이 없는 새 파일끼리는 실제 반영도 합치지 않는다
  const ours = readCopyFile(a.cwd, rel);
  const theirs = readCopyFile(b.cwd, rel);
  if (!ours || !theirs) return true;
  // 저장소에는 아무것도 쓰지 않는다. 임시 폴더의 파일끼리만 합쳐 본다.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-merge-"));
  try {
    const files = [ours, before.stdout, theirs].map((data, i) => {
      const file = path.join(dir, String(i));
      fs.writeFileSync(file, toLf(data), { mode: 0o600 });
      return file;
    });
    return (yield { args: ["merge-file", "-p", ...files], cwd: dir, env: guardEnv() }).status !== 0; // 양수는 겹친 곳 수, 255는 이진 파일 등
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** 두 복사본이 함께 바꾼 파일 하나를 가상으로 합쳐 충돌이 나는지 본다. */
export function copiesConflictOn(a: CopyChanges, b: CopyChanges, rel: string): Promise<boolean> {
  return runStepsAsync(copyConflictSteps(a, b, rel));
}

/** 검사 때 본 파일이 맞는지 확인하며 연다. 링크 따라가기를 막고(NOFOLLOW), 바꿔치기된 FIFO에서 멈추지 않게(NONBLOCK) 한다. 윈도우에는 두 플래그가 없어 0이고 dev·ino 대조가 같은 일을 한다. */
function openChecked(file: string, seen: fs.Stats, rel: string): number {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  const o = fs.fstatSync(fd);
  if (o.isFile() && o.dev === seen.dev && o.ino === seen.ino) return fd;
  fs.closeSync(fd);
  throw new Error(rel); // 검사 뒤 다른 파일로 바뀜
}

/** 저장소에 넣고 번호를 받는다. path가 있으면 작업 폴더 모양(줄바꿈 변환 등)을 git 저장 모양으로 바꿔 넣는다. */
const storeBlob = (plan: ApplyPlan, data: Buffer, rel?: string): string =>
  runStepsSync(step({ args: ["hash-object", "-w", "--stdin", ...(rel === undefined ? ["--no-filters"] : [`--path=${rel}`])], cwd: plan.root, env: plan.env, input: data })).text.trim();

/** 세 내용을 줄 단위로 합친 결과의 번호. 겹치거나 이진 파일이면 null이다. 줄바꿈 차이가 충돌이 되지 않게 git 저장 모양끼리 비교한다. */
function mergeBlobs(plan: ApplyPlan, oids: [ours: string, base: string, theirs: string]): string | null {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-merge-"));
  try {
    const files: string[] = [];
    for (const [i, oid] of oids.entries()) {
      const blob = gitBytes(["cat-file", "blob", oid], plan.root, plan.env, { maxBuffer: APPLY_LIST_MAX });
      if (blob.status !== 0) return null; // 지난 반영의 내용이 git 정리로 사라졌거나, 원 폴더의 수정이 커밋된 적이 없다
      files.push(path.join(dir, String(i)));
      fs.writeFileSync(files[i], blob.stdout, { mode: 0o600 });
    }
    const merged = gitBytes(["merge-file", "-p", ...files], plan.root, plan.env, { maxBuffer: APPLY_LIST_MAX });
    return merged.status === 0 ? storeBlob(plan, merged.stdout) : null;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/**
 * 복사본에서 원 폴더로 옮길 항목을 모두 검사한 뒤 돌려준다. 하나라도 어긋나거나 충돌하면 아무것도 쓰기 전에 던진다.
 * seen은 검사 때 본 원본 파일, link는 검사 때 읽은 링크 값, data는 합친 내용이다. 셋 다 없으면 지울 파일이다.
 */
type ApplyItem = { from: string; to: string; rel: string; link?: string; seen?: fs.Stats; data?: Buffer; mode?: number };
function collectApplyTargets(cwd: string, plan: ApplyPlan): { items: ApplyItem[]; conflicts: string[] } {
  // 서브모듈 자리: 복사본은 비운 채 만들어지므로 비어 있어야 정상이다. 안의 파일은 변경 목록에 나오지 않아 따로 본다.
  for (const row of runStepsSync(step({ args: ["ls-files", "-z", "-s"], cwd, env: guardEnv() })).text.split("\0")) {
    if (!row.startsWith("160000 ")) continue;
    const rel = row.slice(row.indexOf("\t") + 1);
    if (splitListedPath(rel).includes("..")) throw new Error(rel);
    assertPlainPath(cwd, rel);
    const dir = path.join(cwd, rel);
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() && fs.readdirSync(dir).length) throw new Error(rel);
  }
  const gitStat = fs.lstatSync(path.join(plan.root, ".git"), { throwIfNoEntry: false });
  const items: ApplyItem[] = [];
  const conflicts: string[] = [];
  for (const { rel, blocked, now, merge } of plan.todo) {
    if (blocked) continue;
    if (!rel.startsWith(plan.prefix)) throw new Error(rel); // 연 폴더 밖(저장소의 다른 폴더)에는 쓰지 않는다
    assertPlainPath(plan.root, rel, gitStat);
    const from = path.join(cwd, rel);
    const to = path.join(plan.root, rel);
    const t = fs.lstatSync(to, { throwIfNoEntry: false });
    if (merge && !(isRegular(now) && isRegular(merge.ours) && isRegular(merge.base))) { conflicts.push(rel); continue; }
    if (!now) {
      if (t?.isDirectory()) throw new Error(rel);
      if (t) items.push({ from, to, rel });
      continue;
    }
    assertPlainPath(cwd, rel);
    const f = fs.lstatSync(from, { throwIfNoEntry: false });
    if (!f) throw new Error(rel); // 계산한 뒤 사라짐
    if (f.isDirectory()) throw new Error(rel); // 새 내장 저장소나 바뀐 서브모듈
    if (f.isSymbolicLink()) {
      const link = fs.readlinkSync(from);
      const r = path.relative(path.resolve(plan.root, plan.prefix), path.resolve(path.dirname(to), link));
      if (r === ".." || r.startsWith(`..${path.sep}`) || path.isAbsolute(r) || hasGitSegment(r)) throw new Error(rel);
      if (t) throw new Error(rel); // 값이 다른 링크로 바꾼 추적 파일: 복사 때 EEXIST로 실패해 앞선 파일만 쓰이는 것을 막는다
      items.push({ from, to, rel, link });
      continue;
    }
    if (!f.isFile()) throw new Error(rel); // FIFO 같은 특수 파일을 읽다 멈추지 않게
    if (t && !t.isFile()) throw new Error(rel);
    if (!merge) { items.push({ from, to, rel, seen: f }); continue; }
    if (!t) throw new Error(rel);
    const fd = openChecked(from, f, rel);
    let theirs: Buffer;
    try { theirs = fs.readFileSync(fd); } finally { fs.closeSync(fd); }
    let mine = storeBlob(plan, theirs, rel); // 다음 반영의 기준이 될 내용인데 어느 커밋에도 없을 수 있어 저장소에 넣어 둔다
    if (mine !== now.oid) mine = storeBlob(plan, theirs); // 줄바꿈을 변환하지 않는 파일
    const merged = mergeBlobs(plan, [merge.ours!.oid, merge.base!.oid, mine]);
    if (!merged) { conflicts.push(rel); continue; }
    const out = gitBytes(["cat-file", "--filters", `--path=${rel}`, merged], plan.root, plan.env, { maxBuffer: APPLY_LIST_MAX });
    if (out.status !== 0) throw new Error("git cat-file failed");
    const newMode = now.mode && now.mode !== merge.base!.mode;
    plan.memo.applied![rel] = [stateKey({ ...now, oid: mine }), stateKey({ mode: newMode ? now.mode : merge.ours!.mode, oid: merged })];
    items.push({ from, to, rel, data: out.stdout, mode: newMode ? f.mode : t.mode });
  }
  return { items, conflicts };
}

const fileId = (file: string) => { const s = fs.lstatSync(file, { throwIfNoEntry: false }); return s ? `${s.dev}:${s.ino}` : ""; };

/** 임시 이름에 쓴 뒤 이름을 바꿔 넣는다. 중간에 실패해도 원 폴더에 반쯤 쓴 파일이 남지 않는다. */
function replaceFile(to: string, mode: number, write: (out: number) => void): void {
  const tmp = `${to}.aether-apply-${process.pid}`;
  const out = fs.openSync(tmp, "wx");
  try {
    try {
      write(out);
      fs.fchmodSync(out, mode & 0o777); // umask에 깎인 권한을 되돌린다
    } finally { fs.closeSync(out); }
    fs.rmSync(to, { force: true }); // 대상을 지우고 새로 넣어 읽기 전용·실행 권한이 그대로 동작한다
    fs.renameSync(tmp, to);
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

/** 복사본이 바꾼 것만 원 폴더에 옮긴다. 원 폴더도 바꾼 파일은 합치고, 하나라도 충돌하면 아무것도 쓰지 않는다. */
export function applyIsolatedWorkspace(cwd: string, workspaceSource: string): void {
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error(st("notice.workspace.missing"));
  if (!fs.existsSync(workspaceSource)) throw new Error(st("notice.workspace.missing"));
  const sourceStatus = porcelain(workspaceSource);
  if (sourceStatus === null) throw new Error(st("notice.workspace.gitCheckFailed"));
  if (sourceStatus.length) throw new Error(st("notice.workspace.sourceDirty"));
  let conflicts: string[];
  try {
    const plan = runStepsSync(planApply(cwd, workspaceSource));
    const collected = collectApplyTargets(cwd, plan);
    conflicts = collected.conflicts;
    if (!conflicts.length) {
      const written = new Set<string>();
      const removed = collected.items.filter((i) => !i.seen && !i.data && i.link === undefined);
      for (const { from, to, rel, link, seen, data, mode } of collected.items) {
        if (!seen && !data && link === undefined) continue;
        fs.mkdirSync(path.dirname(to), { recursive: true });
        if (link !== undefined) { fs.symlinkSync(link, to); continue; } // 경로를 다시 읽지 않고 검사 때 본 값으로 만든다
        if (data) replaceFile(to, mode!, (out) => fs.writeFileSync(out, data));
        else {
          const fd = openChecked(from, seen!, rel);
          try {
            replaceFile(to, fs.fstatSync(fd).mode, (out) => {
              const buf = Buffer.allocUnsafe(1 << 20);
              for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) fs.writeSync(out, buf, 0, n);
            });
          } finally { fs.closeSync(fd); }
        }
        written.add(fileId(to));
      }
      const top = path.resolve(plan.root, plan.prefix) + path.sep;
      for (const { to } of removed) {
        if (written.has(fileId(to))) continue; // 대소문자만 바꾼 이름이면 옛 이름이 방금 쓴 파일을 가리킨다
        fs.rmSync(to, { force: true });
        // git처럼 비게 된 상위 폴더도 치운다. 비어 있지 않으면 rmdir이 실패해 멈춘다.
        try { for (let dir = path.dirname(to); dir.startsWith(top); dir = path.dirname(dir)) fs.rmdirSync(dir); } catch { /* 남은 파일이 있다 */ }
      }
      try { writeCopyMemo(cwd, plan.memo); } catch (error) {
        // 반영은 끝났다. 기록이 없으면 다음 반영에서 충돌로 멈출 수 있을 뿐 덮어쓰지는 않는다.
        failures.report(error, { component: "session", operation: "session.workspace.apply", severity: "warning" }, `memo:${cwd}`);
      }
    }
  } catch (e) {
    throw new Error(st("notice.workspace.applyFailed") + `: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
  }
  if (conflicts.length) throw new Error(`${st("notice.workspace.applyConflict")}: ${conflicts.slice(0, 5).join(", ")}${conflicts.length > 5 ? ` (+${conflicts.length - 5})` : ""}`);
}

/** 원 폴더에 반영하지 않은 변경이 있거나 확인하지 못하면 던진다. */
export function assertCopyDiscardable(cwd: string, workspaceSource: string): void {
  const copyStatus = porcelain(cwd);
  if (copyStatus === null) throw new Error(st("notice.workspace.gitCheckFailed"));
  if (copyStatus.length) throw new Error(st("notice.workspace.discardDirty"));
  let pending: boolean;
  try {
    pending = runStepsSync(planApply(cwd, workspaceSource)).todo.some((c) => !c.undo); // 복사본 안에서 커밋한 변경은 status에 안 보인다
  } catch (error) {
    failures.report(error, { component: "session", operation: "session.workspace.inspect", severity: "warning" }, `plan:${cwd}`);
    throw new Error(st("notice.workspace.gitCheckFailed"));
  }
  if (pending) throw new Error(st("notice.workspace.discardDirty"));
}

/**
 * 복사본 폴더를 치운다. force가 아니면 반영하지 않은 변경이 있을 때 거절한다.
 * force는 세션 삭제와, 사용자가 확인한 버리기만 쓴다. 원 폴더 자체는 어느 경우에도 지우지 않는다.
 */
export function discardIsolatedWorkspace(cwd: string, workspaceSource: string, opts?: { force?: boolean }): void {
  const force = opts?.force === true;
  if (!fs.existsSync(cwd)) return;
  if (!isLinkedWorktree(cwd) || samePath(cwd, workspaceSource)) return;
  if (!force) assertCopyDiscardable(cwd, workspaceSource);
  let branch = "";
  try {
    branch = git(["rev-parse", "--abbrev-ref", "HEAD"], cwd);
    failures.clear(`branch:${cwd}`);
  } catch (error) {
    failures.report(error, { component: "session", operation: "session.workspace.inspect", severity: "warning" }, `branch:${cwd}`);
    branch = "";
  }
  const source = fs.existsSync(workspaceSource) ? workspaceSource : cwd;
  try {
    git(force ? ["worktree", "remove", "--force", cwd] : ["worktree", "remove", cwd], source, cwd);
  } catch (e) {
    throw new Error(st("notice.workspace.discardFailed") + `: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
  }
  fs.rmSync(copyMemoFile(cwd), { force: true });
  if (branch && branch !== "HEAD" && branch.startsWith("aether/")) {
    try {
      // 확인 없는 폐기는 아직 합쳐지지 않은 브랜치를 남긴다. 확인된 폐기는 그 브랜치도 지운다.
      git(["branch", force ? "-D" : "-d", branch], source);
    } catch {
      /* 다른 작업 트리가 쓰는 브랜치는 남긴다 */
    }
  }
}

export function isolatedWorkspaceExists(cwd: string): boolean {
  try {
    return fs.existsSync(cwd) && fs.statSync(cwd).isDirectory();
  } catch (error) {
    if (!isManagedWorkspacePath(cwd) && ((error as NodeJS.ErrnoException)?.code === "EACCES" || (error as NodeJS.ErrnoException)?.code === "EPERM")) classifyError(error as Error, "user_action");
    failures.file(error, { component: "session", operation: "session.workspace.stat", severity: "warning" }, cwd);
    return false;
  }
}
