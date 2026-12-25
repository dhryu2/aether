/**
 * 작업 복사본 준비 설정: 복사본을 만들 때 가져올 파일과 준비 명령, 버리기 직전에 돌릴 정리 명령.
 * 사용자가 화면에서 저장한 것만 데이터 폴더 `worktree-setup/<키>.json`에 두고 실행한다.
 * 저장소에 든 `.aether/worktree.json`은 제안으로 보여 주기만 한다. 받아 온 저장소가 명령을 실행하게 하면 안 되기 때문이다.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { WorktreeSetup, WorktreeSetupResponse } from "../../shared/project";
import { config } from "../config";
import { st } from "../i18n";
import { reportError } from "../observability/report";
import { modelEnv } from "../providers/modelEnv";
import { guardedGitRunner, isLinkedWorktree, isManagedWorkspacePath } from "./isolatedWorkspace";
import { parseCommand, readSmall } from "./projectCommands";
import { ProjectGitError } from "./projectGit";
import { projectNotesKey } from "./projectNotes";

const SUGGESTED_FILE = path.join(".aether", "worktree.json");
const MAX_COPY_PATHS = 50;
const MAX_COPY_PATH_LEN = 500;
export const SETUP_TIMEOUT_MS = 120_000;
export const TEARDOWN_TIMEOUT_MS = 30_000;
const KILL_GRACE_MS = 1500;
const OUTPUT_TAIL_CHARS = 2000;

const bad = () => new ProjectGitError(400, "routes.project.bodyInvalid");
const fileOf = (key: string) => path.join(config.dataDir, "worktree-setup", `${key}.json`);

/** 원 폴더 기준 상대 경로만 받는다. 위로 나가는 경로, 절대 경로, `.git`은 거절한다. */
function parseCopyPath(v: unknown): string {
  if (typeof v !== "string" || !v.trim() || v.length > MAX_COPY_PATH_LEN || /[\0\r\n]/.test(v)) throw bad();
  if (path.isAbsolute(v) || path.win32.isAbsolute(v) || /^[A-Za-z]:/.test(v)) throw bad();
  const segs = v.trim().split(/[\\/]/).filter((s) => s && s !== ".");
  // 윈도우는 이름 끝의 점과 공백을 무시하므로 그것을 떼고 비교한다.
  if (!segs.length || segs.some((s) => s === ".." || /^(\.git|git~\d+)$/i.test(s.replace(/[. ]+$/, "")))) throw bad();
  return segs.join("/");
}

export function parseWorktreeSetup(body: unknown): WorktreeSetup {
  if (!body || typeof body !== "object") throw bad();
  const { copyPaths = [], setupCommand, teardownCommand } = body as Record<string, unknown>;
  if (!Array.isArray(copyPaths) || copyPaths.length > MAX_COPY_PATHS) throw bad();
  const command = (v: unknown) => (v === undefined || v === "" ? undefined : parseCommand(v));
  const setup = command(setupCommand);
  const teardown = command(teardownCommand);
  return {
    copyPaths: [...new Set(copyPaths.map(parseCopyPath))],
    ...(setup ? { setupCommand: setup } : {}),
    ...(teardown ? { teardownCommand: teardown } : {}),
  };
}

const parseOrNull = (text: string | null): WorktreeSetup | null => {
  if (text === null) return null;
  try {
    return parseWorktreeSetup(JSON.parse(text));
  } catch {
    return null; // 깨졌거나 규칙에 맞지 않는 설정은 없는 것으로 본다
  }
};

/** 사용자가 승인해 저장한 설정. 실행은 이것만 본다. */
export const readWorktreeSetup = (projectPath: string): WorktreeSetup | null => parseOrNull(readSmall(fileOf(projectNotesKey(projectPath))));

export function writeWorktreeSetup(projectPath: string, setup: WorktreeSetup): void {
  const file = fileOf(projectNotesKey(projectPath));
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(setup), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function worktreeSetupResponse(projectPath: string): WorktreeSetupResponse {
  const suggested = parseOrNull(readSmall(path.join(projectPath, SUGGESTED_FILE)));
  return { projectKey: projectNotesKey(projectPath), saved: readWorktreeSetup(projectPath), ...(suggested ? { suggested } : {}) };
}

/** root부터 rel까지 링크를 하나도 지나지 않으면 마지막 항목의 정보, 없으면 undefined. 링크나 폴더 아닌 중간이 있으면 던진다. */
function plainStat(root: string, rel: string): fs.Stats | undefined {
  let p = root;
  const segs = rel.split("/");
  for (const [i, seg] of segs.entries()) {
    p = path.join(p, seg);
    const s = fs.lstatSync(p, { throwIfNoEntry: false });
    if (!s) return undefined;
    if (s.isSymbolicLink() || (i < segs.length - 1 && !s.isDirectory())) throw new Error(rel);
    if (i === segs.length - 1) return s;
  }
  return undefined;
}

/** 승인한 파일을 원 폴더에서 복사본으로 복사한다. 링크와 `.git`은 폴더 안에 있어도 건너뛴다. 복사하지 못한 경로를 돌려준다. */
export async function copyApprovedPaths(source: string, dest: string, copyPaths: readonly string[]): Promise<string[]> {
  const missed: string[] = [];
  for (const rel of copyPaths) {
    try {
      const stat = plainStat(source, rel);
      if (!stat || !(stat.isFile() || stat.isDirectory())) throw new Error(rel);
      plainStat(dest, rel); // 저장소에 커밋된 링크를 따라 복사본 밖에 쓰지 않게 한다
      fs.mkdirSync(path.dirname(path.join(dest, rel)), { recursive: true });
      await fs.promises.cp(path.join(source, rel), path.join(dest, rel), {
        recursive: true,
        mode: fs.constants.COPYFILE_FICLONE,
        filter: (from, to) => {
          const s = fs.lstatSync(from);
          return (s.isFile() || s.isDirectory()) && path.basename(from).toLowerCase() !== ".git" && !fs.lstatSync(to, { throwIfNoEntry: false })?.isSymbolicLink();
        },
      });
    } catch {
      missed.push(rel);
    }
  }
  return missed;
}

export type HookResult = { ok: boolean; timedOut: boolean; exitCode: number | null; output: string };

/** 준비·정리 명령 하나를 셸로 돌린다. 시간을 넘기면 자식까지 함께 끈다. 거부되지 않는다. */
export function runWorktreeCommand(command: string, cwd: string, timeoutMs: number): Promise<HookResult> {
  return new Promise((resolve) => {
    const win = process.platform === "win32";
    const child = spawn(win ? "cmd.exe" : "/bin/sh", win ? ["/c", command] : ["-c", command], { cwd, env: modelEnv(), detached: !win, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let timedOut = false;
    let done = false;
    const signal = (sig: NodeJS.Signals) => {
      try {
        if (!win && child.pid) process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch { /* 이미 끝남 */ }
    };
    const finish = (exitCode: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      if (timedOut) signal("SIGKILL"); // 셸은 끝났어도 SIGTERM을 무시한 자식이 남아 있을 수 있다
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ ok: exitCode === 0 && !timedOut, timedOut, exitCode, output: output.trim() });
    };
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      signal("SIGTERM");
      killTimer = setTimeout(() => finish(null), KILL_GRACE_MS);
    }, timeoutMs);
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8").on("data", (text: string) => { output = (output + text).slice(-OUTPUT_TAIL_CHARS); });
    }
    child.once("error", (e) => { output += e.message; finish(null); });
    // close는 뒤에 남긴 자식이 출력을 쥐고 있으면 오지 않는다. 명령 자체가 끝나면 잠깐만 기다린다.
    child.once("exit", (code) => { const t = setTimeout(() => finish(code), 200); child.once("close", () => { clearTimeout(t); finish(code); }); });
  });
}

/** 원 폴더에 해당하는 복사본 안의 위치. 저장소의 하위 폴더를 열었으면 복사본에서도 그 하위 폴더다. */
async function copyFolderOf(source: string, copy: string): Promise<string> {
  const prefix = (await (await guardedGitRunner(source))(["rev-parse", "--show-prefix"])).replace(/\r?\n$/, "");
  const at = path.join(copy, prefix);
  return fs.statSync(at, { throwIfNoEntry: false })?.isDirectory() ? at : copy; // 다른 브랜치에서 시작하면 그 폴더가 없을 수 있다
}

/** 방금 만든 복사본에 저장된 준비 설정을 적용한다. 실패해도 던지지 않고, 대화에 남길 안내를 돌려준다(할 일이 없었으면 undefined). */
export async function setupWorkspaceCopy(source: string, copy: string): Promise<{ failed: boolean; detail: string } | undefined> {
  const setup = readWorktreeSetup(source);
  if (!setup || (!setup.copyPaths.length && !setup.setupCommand)) return undefined;
  const problems: string[] = [];
  try {
    const at = await copyFolderOf(source, copy);
    const missed = await copyApprovedPaths(source, at, setup.copyPaths);
    if (missed.length) problems.push(st("notice.workspace.copyMissed", { paths: missed.join(", ") }));
    const command = setup.setupCommand;
    if (command) {
      const r = await runWorktreeCommand(command, at, SETUP_TIMEOUT_MS);
      if (!r.ok) {
        problems.push(r.timedOut ? st("notice.workspace.setupTimeout", { seconds: SETUP_TIMEOUT_MS / 1000, command }) : st("notice.workspace.setupFailed", { code: r.exitCode ?? "-", command }));
        if (r.output) problems.push(r.output);
      }
    }
  } catch (error) {
    void reportError(error, { component: "session", operation: "session.workspace.setup" });
    problems.push(st("notice.workspace.setupFailed", { code: "-", command: setup.setupCommand ?? setup.copyPaths.join(", ") }));
  }
  return problems.length ? { failed: true, detail: problems.join("\n") } : { failed: false, detail: st("notice.workspace.setupDone", { command: setup.setupCommand ?? setup.copyPaths.join(", ") }) };
}

/** 복사본을 버리기 직전에 저장된 정리 명령을 돌린다. 실패해도 버리기를 막지 않는다. */
export async function teardownWorkspaceCopy(source: string, copy: string): Promise<void> {
  try {
    const command = readWorktreeSetup(source)?.teardownCommand;
    // 관리하는 복사본 안에서만 돌린다. 메타가 바뀌어 원 폴더를 가리켜도 거기서 정리 명령을 돌리지 않는다.
    if (!command || !fs.existsSync(copy) || !isLinkedWorktree(copy) || !isManagedWorkspacePath(fs.realpathSync(copy))) return;
    const at = fs.existsSync(source) ? await copyFolderOf(source, copy) : copy;
    const r = await runWorktreeCommand(command, at, TEARDOWN_TIMEOUT_MS);
    if (!r.ok) throw new Error(`작업 복사본 정리 명령 실패(${r.timedOut ? "시간 초과" : `종료 코드 ${r.exitCode}`})`);
  } catch (error) {
    void reportError(error, { component: "session", operation: "session.workspace.teardown" });
  }
}
