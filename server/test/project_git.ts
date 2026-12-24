/**
 * 프로젝트 패널 Git 작업 — 모델 호출 0. 임시 데이터 폴더와 임시 git 저장소만 쓴다.
 * 상태·diff·스테이징·되돌리기·커밋·비밀 파일 가림·경로 이탈 차단과 /api/project 라우트를 본다.
 */
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-project-data-")));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-project-root-")));
process.env.AETHER_DATA_DIR = DATA;
process.env.AETHER_PROJECT_ROOT = ROOT;
// 시험 전용 작성자. 사용자 git 설정에 기대지 않는다.
process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = "tester";
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = "tester@example.com";

const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("project_git");
const store = await import("../sessions/persistence");
const pg = await import("../sessions/projectGit");
const express = (await import("express")).default;
const { projectRouter } = await import("../routes/project");

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 300)}`}`);
  cond ? pass++ : fail++;
}
function eq(name: string, actual: unknown, expected: unknown) {
  try {
    assert.deepStrictEqual(actual, expected);
    check(true, name);
  } catch {
    check(false, name, { actual, expected });
  }
}
async function rejects(name: string, p: Promise<unknown>, status: number) {
  try {
    await p;
    check(false, name, "던지지 않음");
  } catch (e) {
    check(e instanceof pg.ProjectGitError && e.status === status, name, (e as Error).message);
  }
}
function git(args: string[], cwd: string) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}
function newRepo(name: string, commit = true) {
  const dir = path.join(ROOT, name);
  fs.mkdirSync(dir);
  git(["init", "-q"], dir);
  if (commit) {
    fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
    fs.writeFileSync(path.join(dir, "b.txt"), "b\n");
    fs.writeFileSync(path.join(dir, "old.txt"), "rename me\nsecond\nthird\nfourth\n");
    git(["add", "."], dir);
    git(["commit", "-q", "-m", "init"], dir);
  }
  return dir;
}
const w = (dir: string, f: string, text: string) => fs.writeFileSync(path.join(dir, f), text);

console.log("\n=== 비-git 폴더 ===");
{
  const plain = path.join(ROOT, "plain");
  fs.mkdirSync(plain);
  eq("isGit:false이고 목록이 비었다", await pg.readProjectGitStatus(plain), { isGit: false, staged: [], unstaged: [], untracked: [], recentCommits: [] });
  check(pg.isHomeFolder(os.homedir()) && !pg.isHomeFolder(plain), "홈 폴더 판정");
}

console.log("\n=== 상태 ===");
const repo = newRepo("alpha");
{
  w(repo, "a.txt", "one\ntwo\n"); // 수정(unstaged)
  w(repo, "new.txt", "n\n"); // 추적 안 함
  fs.mkdirSync(path.join(repo, "dir"));
  w(repo, "dir/inner.txt", "i\n");
  fs.rmSync(path.join(repo, "b.txt")); // 삭제(unstaged)
  git(["mv", "old.txt", "renamed.txt"], repo); // 이름 변경(staged)
  w(repo, "added.txt", "a\n");
  git(["add", "added.txt"], repo); // 추가(staged)
  const s = await pg.readProjectGitStatus(repo);
  check(s.isGit, "isGit");
  check(!!s.branch, "브랜치 이름", s.branch);
  eq("unstaged", s.unstaged.map((f) => [f.path, f.status]).sort(), [["a.txt", "M"], ["b.txt", "D"]]);
  eq("수정 줄 수", s.unstaged.find((f) => f.path === "a.txt")?.additions, 1);
  eq("untracked(폴더 안까지)", s.untracked.map((f) => f.path).sort(), ["dir/inner.txt", "new.txt"]);
  eq("staged", s.staged.map((f) => [f.path, f.status]).sort(), [["added.txt", "A"], ["renamed.txt", "R"]]);
  eq("이름 변경 이전 경로", s.staged.find((f) => f.status === "R")?.oldPath, "old.txt");
  eq("최근 커밋", s.recentCommits.map((c) => c.subject), ["init"]);
  check(s.recentCommits[0].hash.length === 40 && s.recentCommits[0].at > 1e12 && s.recentCommits[0].author === "tester", "커밋 모양", s.recentCommits[0]);
}

console.log("\n=== 하위 폴더가 작업 폴더 ===");
{
  const sub = path.join(repo, "dir");
  const s = await pg.readProjectGitStatus(sub);
  eq("접두를 걷어 낸 경로", s.untracked.map((f) => f.path), ["inner.txt"]);
  eq("폴더 밖 변경은 뺀다", s.unstaged, []);
}

console.log("\n=== diff ===");
{
  const un = await pg.readProjectGitDiff(repo, "a.txt", false);
  check(!!un?.hunks?.length && un.additions === 1, "unstaged diff", un);
  const st = await pg.readProjectGitDiff(repo, "added.txt", true);
  check(!!st?.hunks?.length && st.additions === 1, "staged diff", st);
  const fresh = await pg.readProjectGitDiff(repo, "new.txt", false);
  check(fresh?.kind === "write" && fresh.isCreate === true && !!fresh.hunks?.length, "추적 안 하는 새 파일 미리보기", fresh);
  eq("변경 없는 파일", await pg.readProjectGitDiff(repo, "dir", true), null);
  w(repo, ".env", "TOKEN=abc\n");
  const secret = await pg.readProjectGitDiff(repo, ".env", false);
  check(secret?.redacted === true && !secret.hunks, ".env는 내용을 가린다", secret);
  await rejects("경로 이탈(../) diff는 400", pg.readProjectGitDiff(repo, "../outside.txt", false), 400);
  await rejects("절대 경로 diff는 400", pg.readProjectGitDiff(repo, "/etc/hosts", false), 400);
}

console.log("\n=== 스테이징·해제 ===");
{
  await pg.stageProjectPaths(repo, { paths: ["a.txt", "b.txt", "new.txt"] });
  let s = await pg.readProjectGitStatus(repo);
  eq("선택 스테이징", s.staged.map((f) => f.path).sort(), ["a.txt", "added.txt", "b.txt", "new.txt", "renamed.txt"]);
  await pg.unstageProjectPaths(repo, { paths: ["a.txt"] });
  s = await pg.readProjectGitStatus(repo);
  eq("선택 해제", s.unstaged.map((f) => f.path), ["a.txt"]);
  await pg.unstageProjectPaths(repo, { all: true });
  s = await pg.readProjectGitStatus(repo);
  eq("전체 해제 뒤 스테이징 없음", s.staged, []);
  await pg.stageProjectPaths(repo, { all: true });
  s = await pg.readProjectGitStatus(repo);
  check(s.unstaged.length === 0 && s.untracked.length === 0 && s.staged.length >= 5, "전체 스테이징", s);
  await rejects("경로 이탈 스테이징은 400", pg.stageProjectPaths(repo, { paths: ["../x"] }), 400);
  await rejects("빈 선택은 400", pg.stageProjectPaths(repo, { paths: [] }), 400);
  // 옵션처럼 보이는 이름도 경로로만 다룬다.
  w(repo, "--force", "x\n");
  await pg.stageProjectPaths(repo, { paths: ["--force"] });
  check((await pg.readProjectGitStatus(repo)).staged.some((f) => f.path === "--force"), "옵션 모양 파일 이름도 경로로 처리");
  await pg.unstageProjectPaths(repo, { all: true });
}

console.log("\n=== 되돌리기 ===");
{
  git(["reset", "-q", "--hard"], repo);
  w(repo, "a.txt", "changed\n");
  w(repo, "tmp.txt", "t\n");
  await pg.discardProjectPath(repo, "a.txt");
  eq("tracked 복원", fs.readFileSync(path.join(repo, "a.txt"), "utf8"), "one\n");
  await pg.discardProjectPath(repo, "tmp.txt", true);
  check(!fs.existsSync(path.join(repo, "tmp.txt")), "untracked 삭제");
  await rejects("추적 중인 파일을 untracked로 지우려 하면 409", pg.discardProjectPath(repo, "a.txt", true), 409);
  check(fs.existsSync(path.join(repo, "a.txt")), "그 파일은 남아 있다");
  await rejects("비밀 파일 되돌리기 거절", pg.discardProjectPath(repo, ".env", true), 409);
  await rejects(".git 내부 거절", pg.discardProjectPath(repo, ".git/config"), 409);
  await rejects("경로 이탈 되돌리기는 400", pg.discardProjectPath(repo, "../x", true), 400);
  fs.symlinkSync(path.join(ROOT, "plain"), path.join(repo, "outlink"));
  await rejects("폴더 밖을 가리키는 링크는 경로 검사에서 400", pg.discardProjectPath(repo, "outlink", true), 400);
  fs.rmSync(path.join(repo, "outlink"));
  fs.symlinkSync(path.join(repo, "a.txt"), path.join(repo, "link"));
  await rejects("링크는 지우지 않는다", pg.discardProjectPath(repo, "link", true), 409);
  check(fs.lstatSync(path.join(repo, "link")).isSymbolicLink(), "링크가 남아 있다");
  fs.rmSync(path.join(repo, "link"));
  fs.mkdirSync(path.join(repo, "emptydir"));
  await rejects("디렉터리는 지우지 않는다", pg.discardProjectPath(repo, "emptydir", true), 409);
}

console.log("\n=== 커밋 ===");
{
  await rejects("빈 메시지 400", pg.commitProjectChanges(repo, "  \n"), 400);
  await rejects("스테이징 없으면 409", pg.commitProjectChanges(repo, "아무것도 없음"), 409);
  w(repo, "a.txt", "committed\n");
  await pg.stageProjectPaths(repo, { paths: ["a.txt"] });
  const hash = await pg.commitProjectChanges(repo, "  두 번째 커밋  ");
  eq("커밋 해시가 HEAD", hash, git(["rev-parse", "HEAD"], repo));
  const s = await pg.readProjectGitStatus(repo);
  eq("최근 커밋 순서", s.recentCommits.map((c) => c.subject), ["두 번째 커밋", "init"]);
  // 훅은 돌지 않는다.
  const hook = path.join(repo, ".git", "hooks", "pre-commit");
  fs.writeFileSync(hook, `#!/bin/sh\ntouch "${path.join(ROOT, "hook-ran")}"\nexit 1\n`, { mode: 0o755 });
  w(repo, "a.txt", "hook test\n");
  await pg.stageProjectPaths(repo, { paths: ["a.txt"] });
  await pg.commitProjectChanges(repo, "훅 시험");
  check(!fs.existsSync(path.join(ROOT, "hook-ran")), "pre-commit 훅이 실행되지 않는다");
}

console.log("\n=== 커밋 훅 고지 ===");
{
  const hooked = newRepo("delta");
  const has = async (dir: string) => (await pg.readProjectGitStatus(dir)).hasCommitHooks === true;
  const hook = path.join(hooked, ".git", "hooks", "pre-commit");
  const marker = path.join(ROOT, "status-hook-ran");
  const script = `#!/bin/sh\ntouch "${marker}"\n`;
  check(!(await has(hooked)), ".sample만 있으면 알리지 않는다");
  fs.writeFileSync(hook, script, { mode: 0o644 });
  if (process.platform !== "win32") check(!(await has(hooked)), "실행할 수 없는 파일은 세지 않는다");
  fs.chmodSync(hook, 0o755);
  check(await has(hooked), "실행 가능한 pre-commit");
  check(!fs.existsSync(marker), "상태를 읽어도 훅은 실행되지 않는다");
  fs.mkdirSync(path.join(hooked, "sub"));
  check(await has(path.join(hooked, "sub")), "하위 폴더를 연 경우");
  const linked = path.join(ROOT, "delta-linked");
  git(["worktree", "add", "-q", linked], hooked);
  check(await has(linked), "linked worktree");
  fs.renameSync(hook, path.join(hooked, ".git", "hooks", "commit-msg"));
  check(await has(hooked), "commit-msg");

  // 설정값 해석은 git 설정을 바꾸지 않고 출력 모양으로 본다.
  const dir = (...pairs: string[]) => pg.hooksDirFrom(pairs.map((p) => `${p}\0`).join(""), "/repo/alpha/.git", "/repo/alpha");
  const def = path.join("/repo/alpha/.git", "hooks");
  eq("보호 환경의 값만 있으면 기본 폴더", dir("command", "/dev/null"), def);
  eq("상대 경로는 작업 트리 최상위 기준", dir("local", ".husky", "command", "/dev/null"), path.resolve("/repo/alpha", ".husky"));
  eq("저장소 설정이 전역 설정을 이긴다", dir("global", "/repo/global", "local", "/repo/local", "command", "/dev/null"), path.resolve("/repo/local"));
  eq("빈 값이면 훅 폴더가 없다", dir("local", "", "command", "/dev/null"), null);
}

console.log("\n=== 첫 커밋 전 저장소 ===");
{
  const fresh = newRepo("beta", false);
  w(fresh, "x.txt", "x\n");
  let s = await pg.readProjectGitStatus(fresh);
  eq("커밋 없음", s.recentCommits, []);
  eq("untracked", s.untracked.map((f) => f.path), ["x.txt"]);
  await pg.stageProjectPaths(fresh, { paths: ["x.txt"] });
  const d = await pg.readProjectGitDiff(fresh, "x.txt", true);
  check(!!d?.hunks?.length, "초기 저장소 staged diff", d);
  await pg.unstageProjectPaths(fresh, { paths: ["x.txt"] });
  s = await pg.readProjectGitStatus(fresh);
  eq("초기 저장소 해제", [s.staged.length, s.untracked.map((f) => f.path)], [0, ["x.txt"]]);
  await pg.stageProjectPaths(fresh, { all: true });
  await pg.unstageProjectPaths(fresh, { all: true });
  eq("초기 저장소 전체 해제", (await pg.readProjectGitStatus(fresh)).staged, []);
  check(fs.existsSync(path.join(fresh, "x.txt")), "디스크 파일은 남는다");
}

console.log("\n=== 라우트 ===");
{
  const routeRepo = newRepo("gamma");
  const id = randomUUID();
  fs.mkdirSync(path.join(DATA, id), { recursive: true });
  fs.writeFileSync(path.join(DATA, id, "meta.json"), JSON.stringify({ id, cwd: routeRepo, provider: "claude", name: "라우트", createdAt: Date.now() - 1000 }));
  const events = [
    { kind: "sdk", msg: { type: "assistant", message: { content: [{ type: "tool_use", id: "c1", name: "Edit", input: { file_path: path.join(routeRepo, "a.txt"), old_string: "one", new_string: "ONE" } }] } } },
    { kind: "sdk", msg: { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "c1", content: "o" }] } } },
    { kind: "status", status: "completed" },
  ];
  events.forEach((e, i) => store.appendEvent(id, { seq: i + 1, ts: Date.now() + i, ...e } as never));
  sessionManager.restoreFromDisk();

  const app = express();
  app.use(express.json());
  app.use("/api/project", projectRouter);
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/project`;
  const call = async (method: string, url: string, body?: unknown) => {
    const r = await fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };

  w(routeRepo, "a.txt", "ONE\n");
  w(routeRepo, "fresh.txt", "f\n");
  let r = await call("GET", `/${id}/changes`);
  check(r.status === 200 && r.json.isGit === true && r.json.isHome === false && r.json.projectName === "gamma", "changes 기본 필드", r.json);
  eq("changes 변경 파일", r.json.unstaged.map((f: { path: string }) => f.path), ["a.txt"]);
  eq("changes 세션이 고친 파일", r.json.sessionFiles.map((f: { path: string }) => f.path), ["a.txt"]);
  r = await call("GET", `/${id}/diff?path=a.txt&staged=0`);
  check(r.json.source === "git" && r.json.staged === false && r.json.edits.length === 1, "diff git", r.json);
  r = await call("GET", `/${id}/diff?path=${encodeURIComponent("../x")}`);
  eq("diff 경로 이탈 400", r.status, 400);
  r = await call("GET", `/${id}/diff`);
  eq("diff path 없음 400", r.status, 400);
  r = await call("GET", `/${id}/diff?path=b.txt&staged=0`);
  check(r.json.source === "none" && r.json.edits.length === 0, "변경도 기록도 없으면 none", r.json);
  r = await call("POST", `/${id}/git/stage`, { paths: ["a.txt"] });
  check(r.status === 200 && r.json.ok === true, "stage", r.json);
  r = await call("POST", `/${id}/git/stage`, { paths: "a.txt" });
  eq("stage 본문 오류 400", r.status, 400);
  r = await call("POST", `/${id}/git/commit`, { message: "" });
  eq("빈 커밋 메시지 400", r.status, 400);
  r = await call("POST", `/${id}/git/commit`, { message: "라우트 커밋" });
  check(r.status === 200 && /^[0-9a-f]{40}$/.test(r.json.commitHash), "commit", r.json);
  r = await call("POST", `/${id}/git/commit`, { message: "또" });
  eq("스테이징 없으면 409", r.status, 409);
  r = await call("POST", `/${id}/git/discard`, { path: "fresh.txt", untracked: true });
  check(r.status === 200 && !fs.existsSync(path.join(routeRepo, "fresh.txt")), "discard", r.json);
  r = await call("POST", `/${id}/git/unstage`, { all: true });
  eq("unstage all", r.status, 200);
  r = await call("GET", `/${randomUUID()}/changes`);
  eq("없는 세션 404", r.status, 404);
  r = await call("GET", `/not-an-id/changes`);
  eq("잘못된 id 404", r.status, 404);
  server.close();
}

console.log(`\n${fail === 0 ? "✅" : "❌"} project_git: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
