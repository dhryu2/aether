/**
 * 작업 복사본(git worktree) — 모델 호출 0.
 *
 * 실행기와 무관하다. 원 폴더 밖에 복사본을 만들고, 반영·폐기는 원 폴더 git 상태를 본다.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const source = fs.mkdtempSync(path.join(os.tmpdir(), "aether-iso-src-"));
process.env.AETHER_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "aether-iso-data-"));
process.env.AETHER_PROJECT_ROOT = source;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "aether-iso-wt-"));
process.env.AETHER_WORKTREE_DIR = WORK;
const DATA = process.env.AETHER_DATA_DIR as string;

const {
  prepareIsolatedWorkspace,
  applyIsolatedWorkspace,
  discardIsolatedWorkspace,
  isolatedWorkspaceExists,
  branchNameForWork,
  workspaceCopyState,
  isLinkedWorktree,
  isGitRepo,
  WorkspaceCopyError,
} = await import("../sessions/isolatedWorkspace");
const { st } = await import("../i18n");

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 240)}`}`);
  cond ? pass++ : fail++;
}

function git(args: string[], cwd: string) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

const named = branchNameForWork("sess-iso-1", "로그인 수정");
check(named.startsWith("aether/"), "브랜치 이름은 aether/ 로 시작한다", named);
check(named.includes("sessiso1"), "브랜치에 세션 id 조각이 들어간다", named);

git(["init"], source);
git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "i"], source);
fs.writeFileSync(path.join(source, "seed.txt"), "SEED");
git(["add", "seed.txt"], source);
git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "seed"], source);

{
  const notGit = fs.mkdtempSync(path.join(os.tmpdir(), "aether-iso-nogit-"));
  let threw = false;
  try {
    prepareIsolatedWorkspace(notGit, "no-git");
  } catch {
    threw = true;
  }
  check(threw, "git 저장소가 아니면 분리를 거절한다");
  fs.rmSync(notGit, { recursive: true, force: true });
}

const iso = prepareIsolatedWorkspace(source, "sess-iso-1", "로그인 수정");
check(iso.workspaceSource === source, "원 폴더 경로를 남긴다", iso);
check(iso.cwd !== source, "실제 작업 경로는 원 폴더와 다르다", { cwd: iso.cwd, source });
check(isolatedWorkspaceExists(iso.cwd), "분리된 폴더가 존재한다");
check(iso.cwd.startsWith(fs.realpathSync(WORK)), "분리 경로는 Aether worktree 아래다", iso.cwd);
check(fs.readFileSync(path.join(iso.cwd, "seed.txt"), "utf8") === "SEED", "분리된 폴더는 원 커밋을 본다");
const branch = git(["rev-parse", "--abbrev-ref", "HEAD"], iso.cwd);
check(branch.startsWith("aether/"), "복사본은 이름 있는 브랜치에 있다", branch);
check(branch.includes("sessiso1"), "브랜치에 세션 조각이 있다", branch);

fs.writeFileSync(path.join(iso.cwd, "agent.txt"), "FROM-ISO");
check(!fs.existsSync(path.join(source, "agent.txt")), "원 폴더는 분리된 쓰기를 아직 안 본다");

applyIsolatedWorkspace(iso.cwd, source);
check(fs.readFileSync(path.join(source, "agent.txt"), "utf8") === "FROM-ISO", "적용하면 원 폴더에 파일이 생긴다");
check(isolatedWorkspaceExists(iso.cwd), "적용 후에도 분리 폴더는 남는다");

fs.writeFileSync(path.join(source, "dirty.txt"), "DIRTY");
let applyDirty = false;
try {
  applyIsolatedWorkspace(iso.cwd, source);
} catch {
  applyDirty = true;
}
check(applyDirty, "원 폴더가 더러우면 적용을 거절한다");
fs.rmSync(path.join(source, "dirty.txt"));
git(["add", "agent.txt"], source);
git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "applied"], source);

fs.writeFileSync(path.join(iso.cwd, "uncommitted.txt"), "KEEP");
let discardDirty = false;
try {
  discardIsolatedWorkspace(iso.cwd, source);
} catch {
  discardDirty = true;
}
check(discardDirty, "커밋 안 된 변경이 있으면 폐기를 거절한다");
fs.rmSync(path.join(iso.cwd, "uncommitted.txt"));
execFileSync("git", ["clean", "-fd"], { cwd: iso.cwd, encoding: "utf8" });
execFileSync("git", ["checkout", "--", "."], { cwd: iso.cwd, encoding: "utf8" });

const branchBeforeDiscard = git(["rev-parse", "--abbrev-ref", "HEAD"], iso.cwd);
discardIsolatedWorkspace(iso.cwd, source);
check(!isolatedWorkspaceExists(iso.cwd), "폐기 후 분리 폴더가 없다");
check(fs.existsSync(path.join(source, "agent.txt")), "폐기는 원 폴더의 적용된 파일을 지우지 않는다");
let leftover = "";
try {
  leftover = git(["branch", "--list", branchBeforeDiscard], source);
} catch {
  leftover = "error";
}
check(!leftover.trim(), "폐기 후 aether/ 브랜치도 지운다", leftover);

{
  const iso2 = prepareIsolatedWorkspace(source, "sess-iso-2", "반영표시");
  const clean = await workspaceCopyState(iso2.cwd, source);
  check(clean.needsApply === false && clean.applyBlocked === false, "깨끗한 복사본은 반영 필요가 없다", clean);
  fs.writeFileSync(path.join(iso2.cwd, "pending.txt"), "PENDING");
  const dirtyCopy = await workspaceCopyState(iso2.cwd, source);
  check(dirtyCopy.needsApply === true, "복사본이 더러우면 반영 필요", dirtyCopy);
  fs.writeFileSync(path.join(source, "source-dirty.txt"), "SRC");
  const both = await workspaceCopyState(iso2.cwd, source);
  check(both.needsApply === true && both.applyBlocked === true, "원 폴더가 더러우면 반영 거절과 복사본 dirty를 가른다", both);
  fs.rmSync(path.join(source, "source-dirty.txt"));
  check(isLinkedWorktree(iso2.cwd) === true, "복사본은 연결 작업 트리이다");
  check(isLinkedWorktree(source) === false, "원 폴더는 연결 작업 트리가 아니다");
  check(isGitRepo(source) === true, "원 폴더는 git 저장소다");
  fs.rmSync(path.join(iso2.cwd, "pending.txt"));
  execFileSync("git", ["clean", "-fd"], { cwd: iso2.cwd, encoding: "utf8" });
  discardIsolatedWorkspace(iso2.cwd, source);
}

{
  const forced = prepareIsolatedWorkspace(source, "sess-iso-force", "강제폐기");
  const forcedBranch = git(["rev-parse", "--abbrev-ref", "HEAD"], forced.cwd);
  fs.writeFileSync(path.join(forced.cwd, "keep.txt"), "KEEP");
  git(["add", "keep.txt"], forced.cwd);
  git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "keep"], forced.cwd);
  fs.writeFileSync(path.join(forced.cwd, "dirty.txt"), "DIRTY");
  let refused = false;
  try {
    discardIsolatedWorkspace(forced.cwd, source);
  } catch {
    refused = true;
  }
  check(refused, "확인 없는 폐기는 더러운 복사본을 거절한다");
  check(isolatedWorkspaceExists(forced.cwd), "거절하면 복사본 폴더가 남는다");
  discardIsolatedWorkspace(forced.cwd, source, { force: true });
  check(!isolatedWorkspaceExists(forced.cwd), "확인된 폐기는 더러운 복사본 폴더를 지운다");
  check(!fs.existsSync(path.join(source, "keep.txt")), "강제 폐기는 원 폴더에 복사본 변경을 넣지 않는다");
  check(!fs.existsSync(path.join(source, "dirty.txt")), "강제 폐기는 원 폴더에 미커밋 파일을 넣지 않는다");
  let forcedLeft = "";
  try {
    forcedLeft = git(["branch", "--list", forcedBranch], source);
  } catch {
    forcedLeft = "error";
  }
  check(!forcedLeft.trim(), "확인된 폐기는 병합되지 않은 aether 브랜치도 지운다", forcedLeft);
  discardIsolatedWorkspace(source, source, { force: true });
  check(fs.existsSync(path.join(source, "seed.txt")), "강제 폐기도 원 폴더는 지우지 않는다");
}

{
  const grokRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aether-iso-grok-"));
  const grokDest = path.join(grokRoot, "old-sess");
  git(["worktree", "add", "-b", "aether/legacy-old1", grokDest], source);
  fs.writeFileSync(path.join(grokDest, "legacy.txt"), "OLD");
  let dirtyLegacy = false;
  try {
    discardIsolatedWorkspace(grokDest, source);
  } catch {
    dirtyLegacy = true;
  }
  check(dirtyLegacy, "옛 경로의 더러운 복사본도 폐기를 거절한다");
  check(isolatedWorkspaceExists(grokDest), "거절하면 옛 경로 복사본이 남는다");
  fs.rmSync(path.join(grokDest, "legacy.txt"));
  execFileSync("git", ["clean", "-fd"], { cwd: grokDest, encoding: "utf8" });
  discardIsolatedWorkspace(grokDest, source);
  check(!isolatedWorkspaceExists(grokDest), "깨끗한 옛 경로 복사본은 폐기된다");
  fs.rmSync(grokRoot, { recursive: true, force: true });
}

{
  const { sessionManager } = await import("../sessions/SessionManager");
  await (await import("./support/tempDb")).useTempDiary("isolated_workspace"); // 임시 SQLite 일기
  const store = await import("../sessions/persistence");
  const dirtyId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const cleanId = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
  const dirtyIso = prepareIsolatedWorkspace(source, dirtyId, "삭제거절");
  const cleanIso = prepareIsolatedWorkspace(source, cleanId, "삭제정리");
  const cleanBranch = git(["rev-parse", "--abbrev-ref", "HEAD"], cleanIso.cwd);
  fs.writeFileSync(path.join(dirtyIso.cwd, "keep.txt"), "KEEP");
  const writeDisk = (id: string, cwd: string) => {
    const dir = path.join(DATA, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({
      id,
      cwd,
      workspaceSource: source,
      model: "haiku",
      resumeKey: `sid-${id}`,
      createdAt: 1,
    }));
    store.appendEvent(id, { seq: 1, ts: 1, kind: "status", status: "completed" } as never);
  };
  writeDisk(dirtyId, dirtyIso.cwd);
  writeDisk(cleanId, cleanIso.cwd);
  sessionManager.restoreFromDisk();
  const dirtyBranch = git(["rev-parse", "--abbrev-ref", "HEAD"], dirtyIso.cwd);
  fs.writeFileSync(path.join(source, "blocked.txt"), "BLOCK");
  const dirtyRow = (await sessionManager.listWithCopyState()).find((s) => s.id === dirtyId);
  check(dirtyRow?.needsApply === true, "목록에 복사본 반영 필요가 실린다", dirtyRow);
  check(dirtyRow?.applyBlocked === true, "원 폴더가 더러우면 반영이 막힌다", dirtyRow);
  let applyBlocked = false;
  try {
    sessionManager.applyWorkspace(dirtyId);
  } catch {
    applyBlocked = true;
  }
  check(applyBlocked, "원 폴더가 더러우면 반영은 여전히 거절한다");
  check(sessionManager.delete(dirtyId) === true, "더러운 복사본 작업 삭제는 복사본을 버리고 지운다");
  check(!isolatedWorkspaceExists(dirtyIso.cwd), "삭제 후 더러운 복사본 폴더가 없다");
  check(!sessionManager.list().some((s) => s.id === dirtyId), "삭제 후 더럽던 작업이 목록에 없다");
  check(fs.readFileSync(path.join(source, "blocked.txt"), "utf8") === "BLOCK", "삭제는 원 폴더의 다른 변경을 지우지 않는다");
  let leftoverDirty = "";
  try {
    leftoverDirty = git(["branch", "--list", dirtyBranch], source);
  } catch {
    leftoverDirty = "error";
  }
  check(!leftoverDirty.trim(), "삭제 후 더럽던 복사본의 aether 브랜치가 없다", leftoverDirty);
  fs.rmSync(path.join(source, "blocked.txt"));
  check(sessionManager.delete(cleanId) === true, "깨끗한 복사본 작업은 지워진다");
  check(!isolatedWorkspaceExists(cleanIso.cwd), "삭제 후 깨끗한 복사본이 없다");
  check(!sessionManager.list().some((s) => s.id === cleanId), "삭제 후 작업이 목록에 없다");
  let leftoverClean = "";
  try {
    leftoverClean = git(["branch", "--list", cleanBranch], source);
  } catch {
    leftoverClean = "error";
  }
  check(!leftoverClean.trim(), "삭제 후 aether/ 브랜치가 없다", leftoverClean);

  // 메타의 cwd가 관리 경계 밖이면 반영하지 않는다.
  const outId = "cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa";
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "aether-iso-outside-"));
  fs.writeFileSync(path.join(outside, "evil.txt"), "EVIL");
  writeDisk(outId, outside);
  sessionManager.restoreFromDisk();
  let outErr = false;
  try { sessionManager.applyWorkspace(outId); } catch { outErr = true; }
  check(outErr && !fs.existsSync(path.join(source, "evil.txt")), "관리 경계 밖 복사본은 반영을 거절한다");
  fs.rmSync(outside, { recursive: true, force: true });
}

// 복사본이 실제로 바꾼 것만 옮긴다 — 병렬 작업, 충돌, 삭제, 복사본 안의 커밋
{
  let n = 0;
  const write = (dir: string, rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
  const read = (dir: string, rel: string) => fs.readFileSync(path.join(dir, rel), "utf8");
  const commit = (dir: string) => { git(["add", "-A"], dir); git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "c"], dir); };
  const lines = (...changed: [number, string][]) => Array.from({ length: 9 }, (_, i) => `${changed.find(([at]) => at === i)?.[1] ?? `line ${i}`}\n`).join("");
  const repo = () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-iso-merge-")));
    git(["init", "-q", "-b", "main"], dir);
    write(dir, "a.txt", lines()); write(dir, "b.txt", lines()); write(dir, "dir/only.txt", "ONLY\n");
    commit(dir);
    return dir;
  };
  const copy = (src: string) => prepareIsolatedWorkspace(src, `merge-${++n}`).cwd;
  const apply = (cwd: string, src: string) => { try { applyIsolatedWorkspace(cwd, src); return ""; } catch (e) { return (e as Error).message; } };
  const needs = async (cwd: string, src: string) => (await workspaceCopyState(cwd, src)).needsApply;
  const conflict = st("notice.workspace.applyConflict");
  const repos: string[] = [];
  const fresh = () => { const r = repo(); repos.push(r); return r; };

  {
    const src = fresh(); const A = copy(src); const B = copy(src);
    write(A, "a.txt", lines([0, "A"])); write(B, "b.txt", lines([0, "B"]));
    check(apply(A, src) === "", "복사본 A를 반영한다"); commit(src);
    check(apply(B, src) === "", "이어서 복사본 B를 반영한다");
    check(read(src, "a.txt") === lines([0, "A"]) && read(src, "b.txt") === lines([0, "B"]), "다른 파일을 고친 A와 B가 모두 남는다");
    check(git(["status", "--porcelain"], src) === "M b.txt", "B가 바꾸지 않은 파일은 건드리지 않는다", git(["status", "--porcelain"], src));
  }
  {
    const src = fresh(); const A = copy(src); const B = copy(src);
    write(A, "a.txt", lines([0, "A"])); write(B, "a.txt", lines([8, "B"]));
    apply(A, src); commit(src);
    check(apply(B, src) === "" && read(src, "a.txt") === lines([0, "A"], [8, "B"]), "같은 파일의 다른 줄은 합친다", read(src, "a.txt"));
    check(!(await needs(B, src)), "합쳐서 반영한 직후에는 반영할 것이 없다");
    commit(src);
    check(!(await needs(B, src)), "합친 내용을 커밋한 뒤에도 반영할 것이 없다");
    write(B, "a.txt", lines([8, "B2"]));
    check(apply(B, src) === "" && read(src, "a.txt") === lines([0, "A"], [8, "B2"]), "합친 뒤 같은 줄을 또 고쳐도 충돌로 오해하지 않는다", read(src, "a.txt"));
  }
  {
    const src = fresh(); const A = copy(src); const B = copy(src);
    write(A, "a.txt", lines([0, "A"])); write(B, "a.txt", lines([0, "B"])); write(B, "0-new.txt", "NEW"); fs.rmSync(path.join(B, "dir/only.txt"));
    apply(A, src); commit(src);
    const error = apply(B, src);
    check(error.startsWith(conflict) && error.includes("a.txt"), "같은 줄을 다르게 고치면 충돌 오류로 거절한다", error);
    check(git(["status", "--porcelain"], src) === "" && read(src, "a.txt") === lines([0, "A"]) && !fs.existsSync(path.join(src, "0-new.txt")), "충돌하면 다른 파일도 옮기지 않고 A 상태 그대로다");
    check(await needs(B, src), "거절된 뒤에도 반영 필요로 남는다");
  }
  {
    const src = fresh(); const d = copy(src);
    fs.rmSync(path.join(d, "dir/only.txt"));
    check(await needs(d, src), "지운 것도 반영할 변경이다");
    check(apply(d, src) === "" && !fs.existsSync(path.join(src, "dir")) && fs.existsSync(path.join(src, "a.txt")), "복사본에서 지운 파일은 원 폴더에서도 지운다");
  }
  {
    const src = fresh(); const d = copy(src);
    fs.rmSync(path.join(d, "a.txt")); write(d, "0-new.txt", "NEW");
    write(src, "a.txt", lines([3, "SRC"])); commit(src);
    check(apply(d, src).startsWith(conflict) && read(src, "a.txt") === lines([3, "SRC"]) && git(["status", "--porcelain"], src) === "", "지운 파일을 원 폴더가 고쳤으면 아무것도 바꾸지 않고 거절한다");
  }
  {
    const src = fresh(); const d = copy(src);
    write(d, "a.txt", lines([0, "C"])); write(d, "committed.txt", "C"); fs.rmSync(path.join(d, "b.txt")); commit(d);
    check(git(["status", "--porcelain"], d) === "" && await needs(d, src), "복사본 안에서 커밋한 변경도 반영 필요로 센다");
    let refused = "";
    try { discardIsolatedWorkspace(d, src); } catch (e) { refused = (e as Error).message; }
    check(refused === st("notice.workspace.discardDirty") && fs.existsSync(d), "반영하지 않은 커밋이 있으면 확인 없는 버리기를 거절한다", refused);
    write(d, "later.txt", "L");
    check(apply(d, src) === "" && read(src, "a.txt") === lines([0, "C"]) && read(src, "committed.txt") === "C" && read(src, "later.txt") === "L" && !fs.existsSync(path.join(src, "b.txt")), "커밋한 변경과 안 한 변경을 함께 반영한다");
    check(!(await needs(d, src)), "반영한 직후에는 반영할 것이 없다");
  }
  {
    const src = fresh(); const d = copy(src);
    write(d, "a.txt", lines([0, "1"])); write(d, "extra.txt", "E"); apply(d, src); commit(src);
    write(d, "a.txt", lines([0, "2"]));
    check(apply(d, src) === "" && read(src, "a.txt") === lines([0, "2"]), "반영하고 커밋한 뒤 같은 줄을 다시 고쳐도 반영된다"); commit(src);
    write(d, "a.txt", lines()); fs.rmSync(path.join(d, "extra.txt"));
    check(apply(d, src) === "" && read(src, "a.txt") === lines() && !fs.existsSync(path.join(src, "extra.txt")), "반영했던 변경을 복사본에서 되돌리면 원 폴더도 되돌린다");
  }
  {
    const src = fresh(); const d = copy(src);
    write(d, "a.txt", lines([0, "1"])); apply(d, src); git(["checkout", "--", "."], src);
    check(await needs(d, src), "원 폴더에서 반영을 버리면 다시 반영 필요다");
    write(src, "a.txt", lines([0, "SRC"])); commit(src);
    write(d, "b.txt", lines([0, "1"]));
    check(apply(d, src).startsWith(conflict) && read(src, "a.txt") === lines([0, "SRC"]) && read(src, "b.txt") === lines(), "버린 뒤 원 폴더가 같은 줄을 고쳤으면 덮지 않고 거절한다");
    commit(d); try { git(["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "main"], d); } catch { /* 충돌이 나는 것이 맞다 */ }
    write(d, "a.txt", lines([0, "BOTH"])); commit(d);
    check(apply(d, src) === "" && read(src, "a.txt") === lines([0, "BOTH"]) && read(src, "b.txt") === lines([0, "1"]), "안내대로 복사본에 원본의 최신 커밋을 합치면 반영된다");
  }
  if (fs.existsSync(path.join(source, "SEED.TXT"))) { // 대소문자를 가리지 않는 디스크
    const src = fresh(); const d = copy(src);
    git(["mv", "a.txt", "A.txt"], d); commit(d);
    write(src, "a.txt", lines([3, "SRC"])); commit(src);
    check(apply(d, src).startsWith(conflict) && read(src, "a.txt") === lines([3, "SRC"]), "대소문자만 바꾼 이름이어도 원 폴더의 수정을 덮지 않는다");
    const src2 = fresh(); const d2 = copy(src2);
    git(["mv", "a.txt", "A.txt"], d2);
    check(apply(d2, src2) === "" && fs.readdirSync(src2).includes("A.txt") && read(src2, "A.txt") === lines() && !(await needs(d2, src2)), "대소문자만 바꾼 이름을 반영한다", fs.readdirSync(src2));
    const src3 = fresh(); const d3 = copy(src3);
    write(d3, "Readme.md", "copy\n"); write(src3, "README.md", "source\n"); commit(src3);
    check(apply(d3, src3).startsWith(conflict) && read(src3, "README.md") === "source\n", "대소문자만 다른 새 파일이 원 폴더에 있으면 덮지 않는다");
    const src4 = fresh(); const d4 = copy(src4);
    fs.renameSync(path.join(d4, "a.txt"), path.join(d4, "A.txt")); write(d4, "b.txt", "B\n");
    check(apply(d4, src4) === "" && read(src4, "a.txt") === lines(), "git에 알리지 않고 이름의 대소문자만 바꿔도 파일이 사라지지 않는다");
  }
  if (process.platform !== "win32") {
    const src = fresh(); const d = copy(src);
    write(d, "run.sh", "#!/bin/sh\n"); write(d, "a.txt", lines([0, "1"])); apply(d, src); commit(src);
    fs.chmodSync(path.join(d, "run.sh"), 0o755); fs.chmodSync(path.join(d, "a.txt"), 0o755);
    check(await needs(d, src), "반영한 뒤 실행 권한만 바꿔도 반영 필요다");
    check(apply(d, src) === "" && ["run.sh", "a.txt"].every((f) => (fs.statSync(path.join(src, f)).mode & 0o111) !== 0) && !(await needs(d, src)), "실행 권한 변경을 반영한다");
  }
  {
    const src = fresh(); write(src, "last.txt", "L"); write(src, "stay.txt", "S"); commit(src); const d = copy(src);
    fs.rmSync(path.join(d, "last.txt")); git(["add", "-A"], d);
    git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--amend", "-m", "amended"], d);
    check(await needs(d, src) && apply(d, src) === "" && !fs.existsSync(path.join(src, "last.txt")), "복사본이 출발 커밋을 고쳐 써도 지운 파일을 놓치지 않는다");
  }
  {
    const src = fresh(); const d = copy(src);
    write(src, "from-main.txt", "M"); write(src, "a.txt", lines([0, "SRC"])); commit(src);
    git(["merge", "-q", "--ff-only", "main"], d); write(d, "a.txt", lines([0, "COPY"]));
    check(apply(d, src) === "" && read(src, "a.txt") === lines([0, "COPY"]) && read(src, "from-main.txt") === "M", "복사본이 원 폴더의 최신 커밋을 합친 뒤 고치면 충돌 없이 반영된다");
  }
  {
    const src = fresh(); write(src, ".gitignore", "data/\n"); commit(src); const d = copy(src);
    write(d, "data/x.txt", "X"); check(!(await needs(d, src)), "무시 파일은 반영할 변경으로 세지 않는다");
    git(["add", "-f", "data/x.txt"], d); commit(d);
    check(apply(d, src) === "" && !fs.existsSync(path.join(src, "data")) && await needs(d, src), "원 폴더가 무시하는 경로를 복사본이 커밋했으면 옮기지 않고 남았다고 알린다");
    let refused = false; try { discardIsolatedWorkspace(d, src); } catch { refused = true; }
    check(refused, "그런 커밋이 있으면 확인 없는 버리기를 거절한다");
  }
  {
    // 줄바꿈 변환을 켠 저장소: 원 폴더는 CRLF, 복사본은 LF로 다시 쓴 상태
    const src = fresh(); write(src, ".gitattributes", "a.txt text eol=crlf\n"); fs.rmSync(path.join(src, "a.txt")); git(["checkout", "--", "a.txt"], src); commit(src);
    const d = copy(src);
    write(src, "a.txt", lines([8, "SRC"]).replace(/\n/g, "\r\n")); commit(src);
    write(d, "a.txt", lines([0, "COPY"]));
    check(apply(d, src) === "" && read(src, "a.txt") === lines([0, "COPY"], [8, "SRC"]).replace(/\n/g, "\r\n"), "줄바꿈 모양이 달라도 겹치지 않는 수정은 합친다", read(src, "a.txt"));
  }
  {
    // CRLF로 커밋한 뒤 줄바꿈 변환을 켠 저장소
    const crlf = (text: string) => text.replace(/\n/g, "\r\n");
    const src = fresh(); write(src, "a.txt", crlf(lines())); write(src, "b.txt", crlf(lines())); commit(src);
    write(src, ".gitattributes", "* text=auto\n"); git(["add", ".gitattributes"], src); git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "c"], src);
    const d = copy(src);
    write(d, "a.txt", crlf(lines([0, "COPY"]))); write(d, "b.txt", crlf(lines([0, "COPY"])));
    write(src, "b.txt", crlf(lines([8, "SRC"]))); git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "c", "b.txt"], src);
    const error = apply(d, src);
    check(error === "" && read(src, "a.txt") === crlf(lines([0, "COPY"])) && read(src, "b.txt") === crlf(lines([0, "COPY"], [8, "SRC"])), "CRLF로 커밋된 파일도 거짓 충돌 없이 반영하고 합친다", error);
    check(!(await needs(d, src)), "CRLF 파일을 반영한 직후에는 반영할 것이 없다");
  }
  {
    const src = fresh(); git(["checkout", "-q", "-b", "pr"], src); write(src, "pr.txt", "PR"); commit(src); git(["checkout", "-q", "main"], src);
    write(src, "main-only.txt", "M"); write(src, "a.txt", lines([0, "MAIN"])); commit(src);
    const d = copy(src); git(["checkout", "-q", "pr"], d);
    check(apply(d, src) === "" && read(src, "main-only.txt") === "M" && read(src, "a.txt") === lines([0, "MAIN"]) && read(src, "pr.txt") === "PR", "복사본이 옛 갈래의 브랜치로 옮겨 가도 원 폴더의 최신 내용을 되돌리지 않는다");
  }
  for (const flag of ["--skip-worktree", "--assume-unchanged"]) {
    const src = fresh(); const d = copy(src);
    git(["update-index", flag, "a.txt"], src); write(src, "a.txt", lines([0, "LOCAL"])); write(d, "a.txt", lines([0, "COPY"]));
    check(apply(d, src).startsWith(conflict) && read(src, "a.txt") === lines([0, "LOCAL"]), `git이 숨긴 원 폴더의 수정(${flag})을 덮지 않는다`);
  }
  {
    // 원 폴더가 복사본보다 오래된 브랜치로 옮겨 가도, 그 사이 커밋을 복사본의 변경으로 세지 않는다.
    const src = fresh(); git(["branch", "old"], src); write(src, "newer.txt", "N"); commit(src);
    const d = copy(src); git(["checkout", "-q", "old"], src);
    check(!(await needs(d, src)), "원 폴더가 다른 브랜치로 옮겨 가도 고치지 않은 복사본은 반영할 것이 없다");
    write(d, "b.txt", lines([0, "B"]));
    check(apply(d, src) === "" && !fs.existsSync(path.join(src, "newer.txt")) && read(src, "b.txt") === lines([0, "B"]), "복사본이 고친 것만 옮긴다");
  }
  {
    const src = fresh(); const sub = path.join(src, "dir"); const d = copy(sub);
    write(d, "dir/only.txt", "EDIT\n");
    check(apply(d, sub) === "" && read(src, "dir/only.txt") === "EDIT\n" && !fs.existsSync(path.join(sub, "dir")), "저장소의 하위 폴더를 열었어도 제자리에 반영한다"); commit(src);
    write(d, "a.txt", "OUT"); write(d, "dir/in.txt", "IN");
    check(apply(d, sub) !== "" && git(["status", "--porcelain"], src) === "", "연 폴더 밖의 변경이 있으면 아무것도 쓰지 않고 거절한다");
  }
  {
    const src = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-iso-empty-"))); repos.push(src); git(["init", "-q", "-b", "main"], src);
    const d = copy(src);
    check(!(await needs(d, src)), "커밋 없는 저장소의 새 복사본은 반영할 것이 없다");
    write(d, "first.txt", "F"); write(d, "줄\n바꿈 \"x\".txt", "Q"); commit(d);
    check(await needs(d, src) && apply(d, src) === "" && read(src, "first.txt") === "F" && read(src, "줄\n바꿈 \"x\".txt") === "Q", "커밋 없는 저장소에도 복사본의 커밋을 반영한다");
  }
  check(fs.readdirSync(WORK).filter((f) => f.includes("merge-1.")).length === 1, "기록 파일은 복사본 옆에 둔다");
  for (let i = 1; i <= n; i++) {
    const cwd = path.join(fs.realpathSync(WORK), `merge-${i}`);
    discardIsolatedWorkspace(cwd, repos.find((r) => git(["worktree", "list"], r).includes(`${cwd} `)) ?? cwd, { force: true });
  }
  check(!fs.readdirSync(WORK).some((f) => f.startsWith("merge-")), "버리면 복사본과 기록 파일이 모두 사라진다", fs.readdirSync(WORK));
  for (const r of repos) fs.rmSync(r, { recursive: true, force: true });
}

// git 프로그램이 없는 컴퓨터 — PATH를 빈 폴더로 바꿔 흉내 낸다. 끝나면 반드시 되돌린다.
{
  const kept = prepareIsolatedWorkspace(source, "sess-iso-nogit", "git없음");
  fs.writeFileSync(path.join(kept.cwd, "kept.txt"), "KEPT");
  const emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), "aether-iso-nobin-"));
  const originalPath = process.env.PATH;
  const sourceBefore = fs.readdirSync(source).sort();
  try {
    process.env.PATH = emptyBin;
    check(isGitRepo(source) === false, "git이 없으면 isGitRepo는 false다");
    let createErr: unknown;
    try { prepareIsolatedWorkspace(source, "sess-iso-nogit-2"); } catch (e) { createErr = e; }
    check(createErr instanceof WorkspaceCopyError && (createErr as Error).message === st("notice.workspace.gitMissing"), "git이 없으면 복사본 생성은 gitMissing 문구의 WorkspaceCopyError다", String(createErr));
    let applyErr: unknown;
    try { applyIsolatedWorkspace(kept.cwd, source); } catch (e) { applyErr = e; }
    check(applyErr instanceof Error && applyErr.message === st("notice.workspace.gitCheckFailed"), "상태를 못 읽으면 반영은 gitCheckFailed로 거부된다", String(applyErr));
    check(!fs.existsSync(path.join(source, "kept.txt")) && fs.readdirSync(source).sort().join() === sourceBefore.join(), "거부된 반영은 원 폴더 파일을 바꾸지 않는다");
    let discardErr: unknown;
    try { discardIsolatedWorkspace(kept.cwd, source); } catch (e) { discardErr = e; }
    check(discardErr instanceof Error && discardErr.message === st("notice.workspace.gitCheckFailed"), "상태를 못 읽으면 강제가 아닌 버리기는 거부된다", String(discardErr));
    check(fs.existsSync(path.join(kept.cwd, "kept.txt")), "거부된 버리기 뒤에도 복사본이 남는다");
    check((await workspaceCopyState(kept.cwd, source)).applyBlocked === true, "상태를 못 읽으면 applyBlocked는 true다");
  } finally {
    process.env.PATH = originalPath;
    fs.rmSync(emptyBin, { recursive: true, force: true });
  }
  // PATH를 되돌린 뒤 정리, 그리고 git 저장소가 아닌 폴더는 notGit 문구
  discardIsolatedWorkspace(kept.cwd, source, { force: true });
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), "aether-iso-plain-"));
  let plainErr: unknown;
  try { prepareIsolatedWorkspace(plain, "sess-iso-plain"); } catch (e) { plainErr = e; }
  check(plainErr instanceof WorkspaceCopyError && (plainErr as Error).message === st("notice.workspace.notGit"), "git 저장소가 아닌 폴더는 notGit 문구의 WorkspaceCopyError다", String(plainErr));
  fs.rmSync(plain, { recursive: true, force: true });
}

// 실행 파일은 PATH에서 찾은 절대 경로로만 부른다. PATH의 폴더에 가짜가 있으면 그것을 쓰고, 없으면 열린 폴더 안의 같은 이름 파일을 실행하지 않는다.
{
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "aether-iso-fakebin-"));
  const log = path.join(bin, "calls.log");
  const fake = path.join(bin, "git");
  const script = (file: string) => `#!/bin/sh\necho "$0" >> "${file}"\necho true\n`;
  const planted = fs.mkdtempSync(path.join(os.tmpdir(), "aether-iso-planted-"));
  const plantedLog = path.join(planted, "calls.log");
  fs.writeFileSync(path.join(planted, "git"), script(plantedLog), { mode: 0o755 });
  const originalPath = process.env.PATH;
  const emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), "aether-iso-emptybin-"));
  try {
    if (process.platform !== "win32") { // 셸 스크립트를 실행 파일로 쓰는 시험이라 윈도우에서는 건너뛴다
      fs.writeFileSync(fake, script(log), { mode: 0o755 });
      process.env.PATH = bin;
      check(isGitRepo(planted) === true && fs.existsSync(log) && fs.readFileSync(log, "utf8").trim() === fake, "PATH의 실행 파일을 절대 경로로 부른다");
    }
    process.env.PATH = emptyBin;
    check(isGitRepo(planted) === false && !fs.existsSync(plantedLog), "PATH에 없으면 열린 폴더 안의 같은 이름 파일을 실행하지 않는다");
  } finally {
    process.env.PATH = originalPath;
    for (const d of [bin, planted, emptyBin]) fs.rmSync(d, { recursive: true, force: true });
  }
  const text = fs.readFileSync(new URL("../sessions/isolatedWorkspace.ts", import.meta.url), "utf8");
  check(!/(spawnSync|execFileSync|execFileP|execFile)\("git"/.test(text), "실행 파일을 이름만으로 부르는 곳이 없다");
}

fs.rmSync(source, { recursive: true, force: true });
fs.rmSync(WORK, { recursive: true, force: true });
if (DATA) fs.rmSync(DATA, { recursive: true, force: true });
console.log(`\n${fail === 0 ? "✅" : "❌"} isolated_workspace: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
