/**
 * 프로젝트 패널의 Git 작업: 상태 읽기, 파일 diff, 스테이징, 되돌리기, 커밋, 브랜치 전환, push, PR.
 * 모든 git 호출은 훅·fsmonitor·필터가 막힌 보호 환경에서 배열 인자로 돌리고, 경로 앞에는 `--`를 둔다.
 * 경로는 작업 폴더(cwd) 기준 상대 경로다. push는 접속과 사용자 인증만 풀어 준 전용 실행기로 돌리고, 강제 push는 없다.
 * PR과 CI 로그는 이 컴퓨터에 설치되고 로그인된 GitHub CLI(gh)를 부른다. 토큰은 다루지 않는다.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { MutationPreview } from "../../shared/http";
import type { ProjectBranchesResponse, ProjectChangesResponse, ProjectCiLogResponse, ProjectGitCommit, ProjectGitFile, ProjectGitStatusCode, ProjectPrResponse } from "../../shared/project";
import { config } from "../config";
import { findOnPath } from "../providers/installed";
import { gitEnvAsync, guardedGitRunner, isGitRepoAsync, pushGitRunner } from "./isolatedWorkspace";
import { countLines, parseUnifiedDiff, patch, readBefore } from "./mutationPreview";
import { isSensitiveRealSync, resolveFileUnderCwd, sensitiveIdsSync } from "./safePath";
import { canonPath, isSecretTarget } from "./workspaceFiles";

const execFileP = promisify(execFile);

type ProjectGitErrorKey =
  | "routes.files.pathInvalid"
  | `routes.project.${"messageEmpty" | "nothingStaged" | "protectedPath" | "discardFailed" | "gitFailed" | "bodyInvalid" | "commandBusy" | "notGit"}`
  | `routes.project.${"branchInvalid" | "branchNotFound" | "branchExists" | "branchDirty" | "checkoutFailed" | "checkoutFilter" | "branchChanged" | "folderWorking" | "detachedCommits"}`
  | `routes.project.${"pushNoBranch" | "pushNoRemote" | "pushNeedsUpstream" | "pushUnsafeConfig" | "pushRejected" | "pushBlockedRemote" | "pushFailed"}`
  | `routes.project.${"ghUnavailable" | "prPushFirst" | "prExists" | "prFailed" | "ciLogFailed"}`;

/** 라우트가 문구 키와 상태 코드로 바꿔 답하는 오류. */
export class ProjectGitError extends Error {
  constructor(readonly status: 400 | 409, readonly key: ProjectGitErrorKey) {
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

type Run = (args: string[], opts?: { timeout?: number; maxBuffer?: number }) => Promise<string>;

const branchExists = (run: Run, name: string) => run(["show-ref", "--verify", "--quiet", `refs/heads/${name}`]).then(() => true, () => false);

/** 브랜치 이름으로 쓸 수 있는 글자인가. `@{-1}`처럼 다른 이름으로 풀리는 표기는 거른다. */
export async function validBranchName(run: Run, name: unknown): Promise<boolean> {
  if (typeof name !== "string" || !name || name.length > 200 || name.startsWith("-")) return false;
  return run(["check-ref-format", "--branch", name]).then((out) => out.replace(/\r?\n$/, "") === name, () => false);
}

const currentBranch = async (run: Run) => (await run(["branch", "--show-current"])).trim();

/** 지금 push하면 갈 곳. 이름이 같은 원격 브랜치만 이어진 것으로 본다(다른 이름의 브랜치에 실수로 올리지 않게). */
async function pushTarget(run: Run, branch: string): Promise<(NonNullable<ProjectBranchesResponse["push"]> & { triangular?: true }) | undefined> {
  const soft = (args: string[]) => run(args).then((v) => v.trim(), () => "");
  const remotes = (await soft(["remote"])).split("\n").filter(Boolean);
  const [own, merge] = await Promise.all([soft(["config", "--get", `branch.${branch}.remote`]), soft(["config", "--get", `branch.${branch}.merge`])]);
  // git과 같은 순서로 고른다. 포크에 올리도록 따로 정한 저장소에서 원본에 올리지 않는다.
  const chosen = (await soft(["config", "--get", `branch.${branch}.pushRemote`])) || (await soft(["config", "--get", "remote.pushDefault"]));
  if (chosen && chosen !== own && remotes.includes(chosen)) {
    const ahead = Number(await soft(["rev-list", "--count", "HEAD", "--not", `--remotes=${chosen}`]));
    // 받아 오는 곳(upstream) 설정은 그대로 둔다. 원격에 없는 브랜치일 때만 만들지 확인받는다.
    const known = (await soft(["rev-parse", "--verify", "-q", `refs/remotes/${chosen}/${branch}`])) !== "";
    return { remote: chosen, branch, triangular: true, needsUpstream: !known, ahead: Number.isFinite(ahead) ? ahead : 0 };
  }
  const remote = remotes.includes(own) ? own : remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : "";
  if (!remote) return undefined;
  const tracked = remote === own && merge === `refs/heads/${branch}` && (await soft(["rev-parse", "--verify", "-q", "@{u}"])) !== "";
  const ahead = Number(await soft(["rev-list", "--count", "HEAD", "--not", ...(tracked ? ["@{u}"] : [`--remotes=${remote}`])]));
  return { remote, branch, needsUpstream: !tracked, ahead: Number.isFinite(ahead) ? ahead : 0 };
}

export async function listProjectBranches(cwd: string): Promise<ProjectBranchesResponse> {
  if (!(await isGitRepoAsync(cwd))) return { isGit: false, branches: [] };
  const run = await guardedGitRunner(cwd);
  const [refs, current] = await Promise.all([run(["for-each-ref", "--sort=-committerdate", "--format=%(refname)", "refs/heads"]), currentBranch(run)]);
  const push = current ? await pushTarget(run, current) : undefined;
  return {
    isGit: true,
    ...(current ? { current } : {}),
    branches: refs.split("\n").filter(Boolean).map((r) => r.slice("refs/heads/".length)),
    ...(push ? { push } : {}),
  };
}

/**
 * 저장소 설정의 변환 필터(암호화 등)를 쓰는 브랜치인가. 그 필터는 막아 두었으므로 전환하면 변환되지 않은 내용이 풀린다.
 * shortcut: 필터 이름까지 맞춰 보지 않아, 막힌 필터가 하나라도 있고 .gitattributes에 filter가 있으면 거절한다. 전역 필터만 쓰는 저장소까지 걸리면 이름을 비교한다.
 */
async function usesBlockedFilter(run: Awaited<ReturnType<typeof guardedGitRunner>>, refs: string[]): Promise<boolean> {
  const blocked = await run(["config", "--get-regexp", "^filter\\..*\\.(smudge|process)$", "^$"]).then((v) => v.trim() !== "", () => false);
  if (!blocked) return false;
  for (const ref of refs) {
    const names = (await run(["ls-tree", "-r", "-z", "--name-only", "--full-tree", ref], { maxBuffer: 128 * 1024 * 1024 })).split("\0");
    for (const name of names) {
      if (path.posix.basename(name) === ".gitattributes" && /\bfilter=/.test(await run(["cat-file", "-p", `${ref}:${name}`]))) return true;
    }
  }
  return false;
}

/** 브랜치를 바꾸거나 새로 만든다. 커밋 안 된 변경(새 파일 포함)이 있으면 섞이지 않게 거절한다. */
export async function checkoutProjectBranch(cwd: string, opts: { branch: string; create?: boolean }): Promise<void> {
  if (!(await isGitRepoAsync(cwd))) throw new ProjectGitError(409, "routes.project.notGit");
  const run = await guardedGitRunner(cwd);
  if (!(await validBranchName(run, opts.branch))) throw new ProjectGitError(400, "routes.project.branchInvalid");
  const exists = await branchExists(run, opts.branch);
  if (opts.create && exists) throw new ProjectGitError(409, "routes.project.branchExists");
  if (!opts.create && !exists) throw new ProjectGitError(409, "routes.project.branchNotFound");
  if ((await run(["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=dirty"])).length) throw new ProjectGitError(409, "routes.project.branchDirty");
  // 브랜치 없이 만든 커밋은 떠나는 순간 어느 브랜치에서도 보이지 않는다.
  if (!opts.create && !(await currentBranch(run)) && !(await run(["for-each-ref", "--count=1", "--contains", "HEAD", "refs/heads", "refs/remotes", "refs/tags"])).trim()) throw new ProjectGitError(409, "routes.project.detachedCommits");
  if (!opts.create && (await usesBlockedFilter(run, ["HEAD", `refs/heads/${opts.branch}`]))) throw new ProjectGitError(409, "routes.project.checkoutFilter");
  try {
    await run(["switch", "-q", "--no-guess", "--no-overwrite-ignore", "--no-recurse-submodules", ...(opts.create ? ["-c"] : []), opts.branch], { timeout: 60_000 });
  } catch {
    throw new ProjectGitError(409, "routes.project.checkoutFailed"); // 다른 작업 복사본이 쓰는 브랜치 등
  }
}

/** 현재 브랜치를 같은 이름의 원격 브랜치로 올린다. 원격에 없는 커밋이 앞서 있으면 덮지 않고 거절된다. */
export async function pushProjectBranch(cwd: string, opts: { setUpstream?: boolean; branch?: string } = {}): Promise<{ remote: string; branch: string }> {
  if (!(await isGitRepoAsync(cwd))) throw new ProjectGitError(409, "routes.project.notGit");
  const run = await guardedGitRunner(cwd);
  const branch = await currentBranch(run);
  if (!branch) throw new ProjectGitError(409, "routes.project.pushNoBranch");
  if (opts.branch !== undefined && opts.branch !== branch) throw new ProjectGitError(409, "routes.project.branchChanged");
  const target = await pushTarget(run, branch);
  if (!target) throw new ProjectGitError(409, "routes.project.pushNoRemote");
  if (target.needsUpstream && !opts.setUpstream) throw new ProjectGitError(409, "routes.project.pushNeedsUpstream");
  const push = await pushGitRunner(cwd);
  if (!push) throw new ProjectGitError(409, "routes.project.pushUnsafeConfig");
  const ref = `refs/heads/${branch}`;
  try {
    // 참조를 직접 적어 저장소 설정의 push 규칙(`+`로 시작하는 강제 규칙 포함)을 쓰지 않는다.
    await push(["push", "--quiet", "--no-signed", "--no-follow-tags", "--recurse-submodules=no", ...(target.needsUpstream && !target.triangular ? ["--set-upstream"] : []), "--", target.remote, `${ref}:${ref}`]);
  } catch (error) {
    const text = String((error as { stderr?: unknown }).stderr ?? "");
    if (/transport '.*' not allowed/.test(text)) throw new ProjectGitError(409, "routes.project.pushBlockedRemote");
    throw new ProjectGitError(409, /\[(remote )?rejected\]/.test(text) ? "routes.project.pushRejected" : "routes.project.pushFailed");
  }
  return { remote: target.remote, branch };
}

const GH_LOG_MAX_BYTES = 64 * 1024;

/** gh 실행기. 없으면 null. gh가 안에서 부르는 git도 보호 환경에서 돌고, 스스로 push하지 못한다. */
async function ghRunner(cwd: string): Promise<Run | null> {
  const bin = findOnPath("gh");
  if (!bin || !(await isGitRepoAsync(cwd))) return null;
  const env = { ...(await gitEnvAsync(cwd)), GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
  return async (args, opts = {}) =>
    (await execFileP(bin, args, { cwd, encoding: "utf8", timeout: opts.timeout ?? 20_000, env, maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024 })).stdout;
}

/** 로그인하지 않았거나(종료 코드 4) GitHub 저장소가 아니어서 실패했는가. 오류가 아니라 "쓸 수 없음"이다. */
function ghNotUsable(error: unknown): boolean {
  const e = error as { code?: unknown; stderr?: unknown };
  return e.code === 4 || /gh auth login|known GitHub host|no git remotes found/i.test(String(e.stderr ?? ""));
}

type GhCheck = { status?: string; conclusion?: string; state?: string };

/** 체크 하나의 결과. 실행(status·conclusion)과 옛 상태 알림(state) 두 모양이 섞여 온다. */
function checkResult(c: GhCheck): "passed" | "failed" | "pending" {
  if (c.state === undefined && c.status !== "COMPLETED") return "pending";
  const result = c.state ?? c.conclusion ?? "";
  if (/^(SUCCESS|NEUTRAL|SKIPPED)$/.test(result)) return "passed";
  return /^(PENDING|EXPECTED)$/.test(result) ? "pending" : "failed";
}

export async function readProjectPr(cwd: string): Promise<ProjectPrResponse> {
  const gh = await ghRunner(cwd);
  if (!gh) return { available: false };
  let out: string;
  try {
    out = await gh(["pr", "view", "--json", "number,title,url,state,isDraft,statusCheckRollup"]);
  } catch (error) {
    if (ghNotUsable(error)) return { available: false };
    // 브랜치에 PR이 없을 때도 실패로 끝난다. 브랜치 없이 커밋에 서 있을 때도 같다.
    if (/no (open )?pull requests? found|not on any branch/i.test(String((error as { stderr?: unknown }).stderr ?? ""))) return { available: true, pr: null };
    throw error;
  }
  const pr = JSON.parse(out) as { number: number; title: string; url: string; state: string; isDraft?: boolean; statusCheckRollup?: GhCheck[] | null };
  if (pr.state !== "OPEN") return { available: true, pr: null };
  const checks = { total: 0, passed: 0, failed: 0, pending: 0 };
  for (const c of pr.statusCheckRollup ?? []) {
    checks.total++;
    checks[checkResult(c)]++;
  }
  return { available: true, pr: { number: pr.number, title: pr.title, url: pr.url, isDraft: pr.isDraft === true, checks } };
}

export async function createProjectPr(cwd: string, body: { title: string; body: string; draft?: boolean; base?: string }): Promise<{ url: string }> {
  const gh = await ghRunner(cwd);
  if (!gh) throw new ProjectGitError(409, "routes.project.ghUnavailable");
  const run = await guardedGitRunner(cwd);
  if (!body.title.trim()) throw new ProjectGitError(400, "routes.project.bodyInvalid");
  if (body.base !== undefined && !(await validBranchName(run, body.base))) throw new ProjectGitError(400, "routes.project.branchInvalid");
  const branch = await currentBranch(run);
  if (!branch) throw new ProjectGitError(409, "routes.project.pushNoBranch");
  const target = await pushTarget(run, branch);
  if (!target || target.needsUpstream || target.ahead > 0) throw new ProjectGitError(409, "routes.project.prPushFirst");
  try {
    const out = await gh(["pr", "create", `--title=${body.title.trim()}`, `--body=${body.body}`, ...(body.draft ? ["--draft"] : []), ...(body.base ? [`--base=${body.base}`] : [])], { timeout: 60_000 });
    return { url: /https:\/\/\S+/.exec(out)?.[0] ?? "" };
  } catch (error) {
    if (ghNotUsable(error)) throw new ProjectGitError(409, "routes.project.ghUnavailable");
    throw new ProjectGitError(409, /already exists/i.test(String((error as { stderr?: unknown }).stderr ?? "")) ? "routes.project.prExists" : "routes.project.prFailed");
  }
}

/** 이 브랜치에서 가장 최근에 실패한 GitHub Actions 실행의 실패 로그 끝부분. */
export async function readFailedCiLog(cwd: string): Promise<ProjectCiLogResponse> {
  const gh = await ghRunner(cwd);
  if (!gh) return { available: false };
  const branch = await currentBranch(await guardedGitRunner(cwd));
  if (!branch) throw new ProjectGitError(409, "routes.project.pushNoBranch");
  try {
    const runs = JSON.parse(await gh(["run", "list", `--branch=${branch}`, "--status=failure", "--limit=1", "--json=databaseId,displayTitle,workflowName,url"])) as { databaseId: number; displayTitle?: string; workflowName?: string; url?: string }[];
    const last = runs[0];
    if (!last) return { available: true, run: null, log: "", truncated: false };
    // shortcut: 로그 전체를 받은 뒤 끝만 남긴다. 64MB가 넘는 로그는 실패로 답한다. 그런 로그가 실제로 나오면 흘려 받으며 자른다.
    const raw = Buffer.from((await gh(["run", "view", String(last.databaseId), "--log-failed"], { timeout: 60_000, maxBuffer: 64 * 1024 * 1024 })).replace(/\x1b\[[0-9;]*[A-Za-z]/g, ""));
    const truncated = raw.length > GH_LOG_MAX_BYTES;
    let start = truncated ? raw.length - GH_LOG_MAX_BYTES : 0;
    while (truncated && start < raw.length && (raw[start] & 0xc0) === 0x80) start++; // 글자 중간에서 자르지 않는다
    return {
      available: true,
      run: { id: last.databaseId, title: [last.workflowName, last.displayTitle].filter(Boolean).join(": "), url: last.url ?? "" },
      log: raw.toString("utf8", start),
      truncated,
    };
  } catch (error) {
    if (ghNotUsable(error)) return { available: false };
    throw new ProjectGitError(409, "routes.project.ciLogFailed");
  }
}
