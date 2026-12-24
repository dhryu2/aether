/**
 * 프로젝트 패널의 Git 작업: 상태 읽기, 파일 diff, 스테이징, 되돌리기, 커밋.
 * 모든 git 호출은 훅·fsmonitor·필터가 막힌 보호 환경에서 배열 인자로 돌리고, 경로 앞에는 `--`를 둔다.
 * 경로는 작업 폴더(cwd) 기준 상대 경로다. push는 구현하지 않는다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { MutationPreview } from "../../shared/http";
import type { ProjectChangesResponse, ProjectGitCommit, ProjectGitFile, ProjectGitStatusCode } from "../../shared/project";
import { config } from "../config";
import { guardedGitRunner, isGitRepoAsync } from "./isolatedWorkspace";
import { countLines, parseUnifiedDiff, patch, readBefore } from "./mutationPreview";
import { isSensitiveRealSync, resolveFileUnderCwd, sensitiveIdsSync } from "./safePath";
import { canonPath, isSecretTarget } from "./workspaceFiles";

/** 라우트가 문구 키와 상태 코드로 바꿔 답하는 오류. */
export class ProjectGitError extends Error {
  constructor(readonly status: 400 | 409, readonly key: "routes.files.pathInvalid" | "routes.project.messageEmpty" | "routes.project.nothingStaged" | "routes.project.protectedPath" | "routes.project.discardFailed" | "routes.project.gitFailed" | "routes.project.bodyInvalid" | "routes.project.commandBusy") {
    super(key);
  }
}

type GitStatus = Pick<ProjectChangesResponse, "isGit" | "branch" | "ahead" | "behind" | "staged" | "unstaged" | "untracked" | "recentCommits" | "hasCommitHooks">;

export const isHomeFolder = (cwd: string): boolean => canonPath(cwd) === canonPath(os.homedir());

const codeOf = (c: string): ProjectGitStatusCode => (c === "A" ? "A" : c === "D" ? "D" : c === "R" || c === "C" ? "R" : c === "U" ? "U" : "M");

/** `--numstat -z` 출력에서 경로별 더한 줄·지운 줄을 모은다. 이름이 바뀐 항목은 "추가\t삭제\t\0이전\0새" 모양이다. */
function parseNumstat(out: string): Map<string, { additions: number; deletions: number }> {
  const map = new Map<string, { additions: number; deletions: number }>();
  const parts = out.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(parts[i]);
    if (!m) continue;
    let file = m[3];
    if (file === "") { file = parts[i + 2] ?? ""; i += 2; }
    if (m[1] !== "-") map.set(file, { additions: Number(m[1]), deletions: Number(m[2]) });
  }
  return map;
}

/** 경로 하나가 작업 폴더 밖이면 400. 정상이면 그대로 돌려준다. */
function checkedRel(cwd: string, rel: unknown): string {
  if (typeof rel !== "string" || !rel || rel.includes("\0") || path.isAbsolute(rel)) throw new ProjectGitError(400, "routes.files.pathInvalid");
  try {
    resolveFileUnderCwd(fs.realpathSync.native(cwd), rel);
  } catch {
    throw new ProjectGitError(400, "routes.files.pathInvalid");
  }
  return rel;
}

/**
 * `config --null --show-scope --get-all` 출력과 공통 git 폴더에서 실제 훅 폴더를 고른다.
 * command 범위는 보호 환경이 얹은 값이라 버리고, 남은 것 중 마지막 값이 이긴다. 상대 경로의 기준은 작업 트리 최상위다.
 */
export function hooksDirFrom(configOut: string, commonDir: string, top: string): string | null {
  const parts = configOut.split("\0");
  let set: string | undefined;
  for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i] !== "command") set = parts[i + 1];
  if (set === undefined) return path.join(commonDir, "hooks");
  return set ? path.resolve(top, set) : null;
}

/** 화면 커밋에서 생략되는 커밋 훅이 있는지. 훅은 실행하지 않고 파일 정보만 본다. 못 읽으면 false. */
async function hasCommitHooks(cwd: string, run: Awaited<ReturnType<typeof guardedGitRunner>>): Promise<boolean> {
  try {
    const [conf, common, top] = await Promise.all([
      run(["config", "--null", "--show-scope", "--type=path", "--get-all", "core.hooksPath"]),
      run(["rev-parse", "--git-common-dir"]),
      run(["rev-parse", "--show-toplevel"]),
    ]);
    const dir = hooksDirFrom(conf, path.resolve(fs.realpathSync.native(cwd), common.replace(/\r?\n$/, "")), top.replace(/\r?\n$/, ""));
    return dir !== null && ["pre-commit", "commit-msg"].some((name) => {
      const stat = fs.statSync(path.join(dir, name), { throwIfNoEntry: false });
      // 윈도우에는 실행 비트가 없다.
      return !!stat?.isFile() && (process.platform === "win32" || (stat.mode & 0o111) !== 0);
    });
  } catch {
    return false;
  }
}

export async function readProjectGitStatus(cwd: string): Promise<GitStatus> {
  if (!(await isGitRepoAsync(cwd))) return { isGit: false, staged: [], unstaged: [], untracked: [], recentCommits: [] };
  const run = await guardedGitRunner(cwd);
  const soft = (args: string[]) => run(args).catch(() => null);
  // status·diff 경로는 저장소 루트 기준이라, 하위 폴더가 작업 폴더면 그 접두를 걷어 낸다. 작업 폴더 밖 변경은 목록에서 뺀다.
  const prefix = (await run(["rev-parse", "--show-prefix"])).trim();
  const [status, numUnstaged, numStaged, branch, counts, log, hooks] = await Promise.all([
    run(["status", "--porcelain=v1", "-z", "-uall", "--", "."]),
    soft(["diff", "--no-ext-diff", "--no-textconv", "--numstat", "-z", "--relative", "--"]),
    soft(["diff", "--cached", "--no-ext-diff", "--no-textconv", "--numstat", "-z", "--relative", "--"]),
    soft(["branch", "--show-current"]),
    soft(["rev-list", "--left-right", "--count", "@{u}...HEAD"]),
    soft(["log", "--no-show-signature", "-n", "10", "--format=%H%x1f%h%x1f%s%x1f%ct%x1f%an"]),
    hasCommitHooks(cwd, run),
  ]);
  const un = parseNumstat(numUnstaged ?? "");
  const st = parseNumstat(numStaged ?? "");
  const strip = (p: string) => (prefix && p.startsWith(prefix) ? p.slice(prefix.length) : p);
  const staged: ProjectGitFile[] = [];
  const unstaged: ProjectGitFile[] = [];
  const untracked: ProjectGitFile[] = [];
  const entries = status.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.length < 4) continue;
    const x = e[0];
    const y = e[1];
    const file = strip(e.slice(3));
    const renamed = x === "R" || x === "C" || y === "R" || y === "C";
    const oldPath = renamed ? strip(entries[++i] ?? "") : undefined;
    if (x === "?" && y === "?") { untracked.push({ path: file, status: "?", staged: false }); continue; }
    if (x === "!") continue;
    const conflict = x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D");
    if (conflict) { unstaged.push({ path: file, status: "U", staged: false }); continue; }
    if (x !== " ") staged.push({ path: file, status: codeOf(x), staged: true, ...st.get(file), ...(oldPath && (x === "R" || x === "C") ? { oldPath } : {}) });
    if (y !== " ") unstaged.push({ path: file, status: codeOf(y), staged: false, ...un.get(file), ...(oldPath && (y === "R" || y === "C") ? { oldPath } : {}) });
  }
  const recentCommits: ProjectGitCommit[] = (log ?? "").split("\n").filter(Boolean).map((line) => {
    const [hash, shortHash, subject, ct, author] = line.split("\x1f");
    return { hash, shortHash, subject, at: Number(ct) * 1000, author };
  });
  const [behind, ahead] = (counts ?? "").trim().split(/\s+/).map(Number);
  const name = (branch ?? "").trim();
  return { isGit: true, ...(name ? { branch: name } : {}), ...(Number.isFinite(ahead) ? { ahead, behind } : {}), staged, unstaged, untracked, recentCommits, ...(hooks ? { hasCommitHooks: true } : {}) };
}

/** 파일 하나의 변경 내용. 변경이 없으면 null이고, 비밀 파일은 내용을 가린다. 경계를 벗어나면 400. */
export async function readProjectGitDiff(cwd: string, relPath: string, staged: boolean): Promise<MutationPreview | null> {
  const rel = checkedRel(cwd, relPath);
  if (isSecretTarget(cwd, rel) || isSensitiveRealSync(canonPath(path.resolve(cwd, rel)), sensitiveIdsSync())) return { kind: "edit", path: relPath, redacted: true };
  const run = await guardedGitRunner(cwd);
  const diffArgs = ["diff", ...(staged ? ["--cached"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "-U3", "--", rel];
  let out = "";
  try {
    out = await run(diffArgs, { maxBuffer: config.diffMaxBytes });
  } catch (error) {
    if ((error as { code?: unknown }).code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw error;
    return { kind: "edit", path: relPath, truncated: true };
  }
  const { hunks, inexact } = parseUnifiedDiff(out);
  if (hunks.length) return { kind: "edit", path: relPath, hunks, ...(inexact ? { inexact: true } : {}), ...countLines(hunks) };
  if (/^Binary files /m.test(out)) return { kind: "edit", path: relPath, binary: true };
  if (staged) return null;
  // 추적하지 않는 새 파일은 git diff에 안 나오므로 디스크에서 직접 읽어 새 파일로 보여 준다.
  const others = await run(["ls-files", "--others", "--exclude-standard", "-z", "--", rel]);
  if (!others.split("\0").includes(rel)) return null;
  const b = readBefore(resolveFileUnderCwd(fs.realpathSync.native(cwd), rel).real);
  if (b.binary) return { kind: "write", path: relPath, binary: true, isCreate: true, totalBytes: b.totalBytes };
  if (b.before === null) return null;
  return { kind: "write", path: relPath, isCreate: true, truncated: b.truncated, totalBytes: b.totalBytes, ...(b.truncated ? {} : patch(relPath, "", b.before)) };
}

type PathSel = { paths?: string[]; all?: boolean };

function selection(cwd: string, sel: PathSel): string[] | "all" {
  if (sel.all) return "all";
  if (!sel.paths?.length) throw new ProjectGitError(400, "routes.project.bodyInvalid");
  return sel.paths.map((p) => checkedRel(cwd, p));
}

export async function stageProjectPaths(cwd: string, sel: PathSel): Promise<void> {
  const paths = selection(cwd, sel);
  await (await guardedGitRunner(cwd))(["add", "-A", "--", ...(paths === "all" ? ["."] : paths)]);
}

export async function unstageProjectPaths(cwd: string, sel: PathSel): Promise<void> {
  const paths = selection(cwd, sel);
  const run = await guardedGitRunner(cwd);
  const target = paths === "all" ? ["."] : paths;
  const hasHead = await run(["rev-parse", "--verify", "-q", "HEAD"]).then(() => true, () => false);
  // 첫 커밋 전에는 되돌릴 HEAD가 없어 인덱스에서만 뺀다(디스크 파일은 그대로).
  if (hasHead) await run(["reset", "-q", "HEAD", "--", ...target]);
  else await run(["rm", "-q", "--cached", "-r", "--ignore-unmatch", "--", ...target]);
}

/** 변경 하나를 되돌린다. 추적 안 하는 새 파일은 지우고, 추적 중인 파일은 스테이징 전 상태(인덱스)로 복원한다. */
export async function discardProjectPath(cwd: string, relPath: string, untracked = false): Promise<void> {
  const rel = checkedRel(cwd, relPath);
  if (isSecretTarget(cwd, rel) || isSensitiveRealSync(canonPath(path.resolve(cwd, rel)), sensitiveIdsSync())) throw new ProjectGitError(409, "routes.project.protectedPath");
  const realCwd = fs.realpathSync.native(cwd);
  // 마지막 이름은 링크를 따라가지 않도록, 부모만 실제 경로로 풀고 이름을 붙여 직접 본다.
  const abs = path.resolve(realCwd, rel);
  const target = path.join(resolveFileUnderCwd(realCwd, path.dirname(abs)).real, path.basename(abs));
  const run = await guardedGitRunner(cwd);
  if (untracked) {
    const others = await run(["ls-files", "--others", "--exclude-standard", "-z", "--", rel]);
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!others.split("\0").includes(rel) || !stat?.isFile()) throw new ProjectGitError(409, "routes.project.discardFailed");
    await fs.promises.unlink(target);
    return;
  }
  if (fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) throw new ProjectGitError(400, "routes.files.pathInvalid");
  try {
    await run(["checkout", "--", rel]);
  } catch {
    throw new ProjectGitError(409, "routes.project.discardFailed");
  }
}

/** 스테이징된 변경을 커밋하고 해시를 돌려준다. 훅은 보호 환경에서 꺼져 있다. */
export async function commitProjectChanges(cwd: string, message: string): Promise<string> {
  const text = message.trim();
  if (!text) throw new ProjectGitError(400, "routes.project.messageEmpty");
  const run = await guardedGitRunner(cwd);
  const nothing = await run(["diff", "--cached", "--no-ext-diff", "--no-textconv", "--quiet"]).then(() => true, (e: { code?: unknown }) => {
    if (e.code === 1) return false;
    throw e;
  });
  if (nothing) throw new ProjectGitError(409, "routes.project.nothingStaged");
  await run(["commit", "-q", "--no-gpg-sign", "-m", text], { timeout: 30_000 });
  return (await run(["rev-parse", "HEAD"])).trim();
}
