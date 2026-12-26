/**
 * 브랜치 전환, push, PR, 실패한 CI 로그 회수 시험. 모델과 네트워크를 쓰지 않는다.
 * 원격은 임시 bare 저장소이고, gh는 인자를 적어 두는 가짜 실행 파일이다.
 */
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-gitremote-")));
const ROOT = path.join(TMP, "root");
const BIN = path.join(TMP, "bin");
fs.mkdirSync(ROOT);
fs.mkdirSync(BIN);
process.env.AETHER_DATA_DIR = path.join(TMP, "data");
fs.mkdirSync(process.env.AETHER_DATA_DIR);
process.env.AETHER_AUTH_MODE = "off";
process.env.AETHER_PROJECT_ROOT = ROOT;
process.env.AETHER_ALLOWED_ROOTS = ROOT;
process.env.AETHER_TEST_FILE_PUSH = "1";
// 이 컴퓨터의 git 설정과 진짜 gh가 시험에 섞이지 않게 한다.
process.env.GIT_CONFIG_GLOBAL = path.join(TMP, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n");
const realGit = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
fs.symlinkSync(realGit, path.join(BIN, "git"));
process.env.PATH = `${BIN}:/usr/bin:/bin`;

await (await import("./support/tempDb")).useTempDiary("project_git_remote");
const g = await import("../sessions/projectGit");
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
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const keyOf = (p: Promise<unknown>) => p.then(() => "ok", (e) => (e as { key?: string }).key ?? String(e));

const remote = path.join(TMP, "remote.git");
const repo = path.join(ROOT, "my-app");
fs.mkdirSync(repo);
git(TMP, "init", "-q", "--bare", remote);
git(repo, "init", "-q", "-b", "main");
fs.writeFileSync(path.join(repo, "a.txt"), "1\n");
git(repo, "add", "-A");
git(repo, "commit", "-qm", "init");

const app = express();
app.use(express.json());
app.use("/api/project", projectRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/project/folder`;
async function call(method: string, url: string, body?: object) {
  const r = await fetch(`${origin}/${url}${body ? "" : `?path=${encodeURIComponent(repo)}`}`, {
    method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ path: repo, ...body }) } : {}),
  });
  return { status: r.status, json: (await r.json()) as any };
}

try {
  console.log("\n=== 브랜치 목록과 전환 ===");
  eq("원격이 없으면 push할 곳이 없다", await g.listProjectBranches(repo), { isGit: true, current: "main", branches: ["main"] });
  eq("원격 없는 push는 거절", await keyOf(g.pushProjectBranch(repo, { setUpstream: true })), "routes.project.pushNoRemote");
  git(repo, "remote", "add", "origin", remote);
  eq("새 브랜치 생성 200", (await call("POST", "git/checkout", { branch: "feature/x", create: true })).status, 200);
  eq("만든 브랜치로 옮겨 갔다", git(repo, "branch", "--show-current"), "feature/x");
  eq("같은 이름을 또 만들면 거절", await keyOf(g.checkoutProjectBranch(repo, { branch: "feature/x", create: true })), "routes.project.branchExists");
  for (const bad of ["-f", "@{-1}", "a..b", "a b", "", "HEAD~1"]) eq(`잘못된 이름 거절: ${JSON.stringify(bad)}`, await keyOf(g.checkoutProjectBranch(repo, { branch: bad, create: true })), "routes.project.branchInvalid");
  eq("없는 브랜치로 전환은 거절", await keyOf(g.checkoutProjectBranch(repo, { branch: "nope" })), "routes.project.branchNotFound");
  fs.writeFileSync(path.join(repo, "a.txt"), "dirty\n");
  eq("고친 파일이 있으면 409", (await call("POST", "git/checkout", { branch: "main" })).status, 409);
  eq("거절하면 브랜치와 파일이 그대로다", [git(repo, "branch", "--show-current"), fs.readFileSync(path.join(repo, "a.txt"), "utf8")], ["feature/x", "dirty\n"]);
  git(repo, "checkout", "-q", "--", "a.txt");
  fs.writeFileSync(path.join(repo, "new.txt"), "n\n");
  eq("추적하지 않는 새 파일이 있어도 409", (await call("POST", "git/checkout", { branch: "main" })).status, 409);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "new file");
  const hookRan = path.join(TMP, "hook-ran");
  for (const name of ["post-checkout", "pre-push"]) fs.writeFileSync(path.join(repo, ".git", "hooks", name), `#!/bin/sh\ntouch '${hookRan}'\n`, { mode: 0o755 });
  eq("깨끗하면 전환 200", (await call("POST", "git/checkout", { branch: "main" })).status, 200);
  await g.checkoutProjectBranch(repo, { branch: "feature/x" });
  {
    git(repo, "config", "status.showUntrackedFiles", "no");
    fs.writeFileSync(path.join(repo, "loose.txt"), "n\n");
    eq("새 파일을 숨기는 설정이어도 거절", await keyOf(g.checkoutProjectBranch(repo, { branch: "main" })), "routes.project.branchDirty");
    fs.rmSync(path.join(repo, "loose.txt"));
    git(repo, "config", "--unset", "status.showUntrackedFiles");

    // 따로 만든 저장소: other에는 local.cfg가 커밋돼 있고 main에서는 무시한다.
    const second = path.join(ROOT, "second");
    fs.mkdirSync(second);
    git(second, "init", "-q", "-b", "other");
    fs.writeFileSync(path.join(second, "local.cfg"), "THEIRS\n");
    git(second, "add", "-A");
    git(second, "commit", "-qm", "other");
    git(second, "switch", "-qc", "main");
    git(second, "rm", "-q", "local.cfg");
    fs.writeFileSync(path.join(second, ".gitignore"), "local.cfg\n");
    git(second, "add", "-A");
    git(second, "commit", "-qm", "main");
    fs.writeFileSync(path.join(second, "local.cfg"), "MINE\n");
    eq("무시하는 파일을 덮어쓰는 전환은 거절", await keyOf(g.checkoutProjectBranch(second, { branch: "other" })), "routes.project.checkoutFailed");
    eq("무시하는 파일과 브랜치가 그대로다", [fs.readFileSync(path.join(second, "local.cfg"), "utf8"), git(second, "branch", "--show-current")], ["MINE\n", "main"]);
    fs.rmSync(path.join(second, "local.cfg"));
    git(second, "config", "filter.crypt.smudge", "cat");
    await g.checkoutProjectBranch(second, { branch: "other" });
    eq("필터 설정만 있고 쓰지 않으면 전환한다", git(second, "branch", "--show-current"), "other");
    fs.writeFileSync(path.join(second, ".gitattributes"), "*.key filter=crypt\n");
    git(second, "add", "-A");
    git(second, "commit", "-qm", "attrs");
    eq("막힌 필터를 쓰는 브랜치는 전환하지 않는다", await keyOf(g.checkoutProjectBranch(second, { branch: "main" })), "routes.project.checkoutFilter");
  }

  {
    git(repo, "-c", "core.hooksPath=/dev/null", "switch", "-q", "--detach");
    fs.writeFileSync(path.join(repo, "work.txt"), "w\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "detached work");
    const lone = git(repo, "rev-parse", "HEAD");
    eq("어느 브랜치에도 없는 커밋을 두고 떠나지 않는다", [await keyOf(g.checkoutProjectBranch(repo, { branch: "main" })), git(repo, "rev-parse", "HEAD")], ["routes.project.detachedCommits", lone]);
    await g.checkoutProjectBranch(repo, { branch: "rescue", create: true });
    eq("새 브랜치를 만들면 옮겨 갈 수 있다", await keyOf(g.checkoutProjectBranch(repo, { branch: "feature/x" })), "ok");
    git(repo, "-c", "core.hooksPath=/dev/null", "switch", "-q", "--detach");
    eq("브랜치에 있는 커밋이면 그냥 전환한다", await keyOf(g.checkoutProjectBranch(repo, { branch: "feature/x" })), "ok");
    git(repo, "branch", "-qD", "rescue");

    const { sessionManager } = await import("../sessions/SessionManager");
    const mock = await import("./support/mockProvider");
    (await import("../providers/registry")).__registerProviderForTest(mock.mockEntry);
    const live = sessionManager.create({ cwd: repo, provider: mock.MOCK_PROVIDER });
    mock.mockState.manualReply = true;
    await live.push("일해 줘");
    eq("AI가 일하는 폴더의 브랜치는 바꾸지 않는다", [(await call("POST", "git/checkout", { branch: "main" })).status, git(repo, "branch", "--show-current")], [409, "feature/x"]);
    mock.mockState.manualReply = false;
    sessionManager.delete(live.id);
  }

  console.log("\n=== push ===");
  eq("처음 올리는 브랜치와 커밋 수", (await call("GET", "git/branches")).json.push, { remote: "origin", branch: "feature/x", needsUpstream: true, ahead: 2 });
  eq("처음 올리기는 명시해야 한다", await keyOf(g.pushProjectBranch(repo)), "routes.project.pushNeedsUpstream");
  eq("확인한 브랜치와 다르면 거절", await keyOf(g.pushProjectBranch(repo, { setUpstream: true, branch: "main" })), "routes.project.branchChanged");
  eq("push 성공", (await call("POST", "git/push", { setUpstream: true, branch: "feature/x" })).json, { ok: true, remote: "origin", branch: "feature/x" });
  eq("원격에 같은 커밋이 있다", git(remote, "rev-parse", "refs/heads/feature/x"), git(repo, "rev-parse", "HEAD"));
  eq("올린 뒤에는 앞선 커밋이 없다", (await g.listProjectBranches(repo)).push, { remote: "origin", branch: "feature/x", needsUpstream: false, ahead: 0 });
  check(!fs.existsSync(hookRan), "저장소 훅은 돌지 않는다");

  // 원격이 앞서 있으면 덮지 않는다. 저장소가 강제 push 규칙을 적어 두었어도 같다.
  const pushed = git(repo, "rev-parse", "HEAD");
  git(repo, "config", "remote.origin.push", "+refs/heads/*:refs/heads/*");
  git(repo, "commit", "-q", "--amend", "-m", "rewritten");
  eq("이력을 고쳐 쓴 push는 거절", await keyOf(g.pushProjectBranch(repo)), "routes.project.pushRejected");
  eq("원격은 그대로다", git(remote, "rev-parse", "refs/heads/feature/x"), pushed);
  git(repo, "reset", "-q", "--hard", pushed);
  git(repo, "config", "--unset", "remote.origin.push");

  // 다른 이름의 원격 브랜치를 따라가는 브랜치가 그쪽에 올라가면 안 된다.
  git(repo, "push", "-q", "origin", "main");
  git(repo, "switch", "-q", "-c", "topic", "--track", "origin/main");
  eq("이름이 다른 업스트림은 처음 올리는 것으로 본다", (await g.listProjectBranches(repo)).push?.needsUpstream, true);
  git(repo, "switch", "-q", "feature/x");

  {
    const fork = path.join(TMP, "fork.git");
    git(TMP, "init", "-q", "--bare", fork);
    git(repo, "remote", "add", "fork", fork);
    git(repo, "config", "remote.pushDefault", "fork");
    eq("따로 정한 push 원격을 고른다", (await g.listProjectBranches(repo)).push?.remote, "fork");
    eq("새 원격 브랜치는 확인받는다", await keyOf(g.pushProjectBranch(repo)), "routes.project.pushNeedsUpstream");
    await g.pushProjectBranch(repo, { setUpstream: true });
    eq("그 원격에 올리고 받아 오는 곳은 그대로 둔다", [git(fork, "rev-parse", "refs/heads/feature/x"), git(repo, "config", "branch.feature/x.remote")], [git(repo, "rev-parse", "HEAD"), "origin"]);
    eq("올린 뒤에는 다시 묻지 않는다", (await g.listProjectBranches(repo)).push?.needsUpstream, false);
    git(repo, "config", "--unset", "remote.pushDefault");
    git(repo, "remote", "remove", "fork");
  }

  fs.writeFileSync(path.join(repo, "b.txt"), "b\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "b");
  const evil = path.join(TMP, "evil-ran");
  for (const [key, value] of [
    ["core.sshCommand", `touch '${evil}'; false`],
    ["credential.helper", `!touch '${evil}'`],
    ["credential.https://example.com.helper", `!touch '${evil}'`],
    ["core.askPass", evil],
    ["http.proxy", "http://127.0.0.1:1"],
    ["http.https://example.com/.sslVerify", "false"],
    ["remote.origin.receivepack", `touch '${evil}'; git-receive-pack`],
  ]) {
    git(repo, "config", "--local", key, value);
    eq(`저장소 설정이 ${key}를 바꾸면 거절`, await keyOf(g.pushProjectBranch(repo)), "routes.project.pushUnsafeConfig");
    git(repo, "config", "--local", "--unset", key);
  }
  fs.writeFileSync(path.join(TMP, "extra.cfg"), `[core]\n\tsshCommand = touch '${evil}'\n`);
  git(repo, "config", "--local", "include.path", path.join(TMP, "extra.cfg"));
  eq("불러온 설정 파일에 숨겨도 거절", (await call("POST", "git/push", {})).status, 409);
  git(repo, "config", "--local", "--unset", "include.path");
  check(!fs.existsSync(evil), "심어 둔 명령은 돌지 않았다");
  delete process.env.AETHER_TEST_FILE_PUSH;
  eq("평소에는 로컬 경로 원격으로 push하지 않는다", await keyOf(g.pushProjectBranch(repo)), "routes.project.pushBlockedRemote");
  process.env.AETHER_TEST_FILE_PUSH = "1";

  console.log("\n=== GitHub CLI ===");
  eq("gh가 없으면 쓸 수 없음", (await call("GET", "git/pr")).json, { available: false });
  eq("gh가 없으면 CI 로그도 쓸 수 없음", (await call("POST", "git/ci-failed-log", {})).json, { available: false });
  eq("gh가 없으면 PR 만들기는 409", (await call("POST", "git/pr", { title: "t", body: "" })).status, 409);

  const state = path.join(TMP, "gh-state");
  const log = path.join(TMP, "gh-log.json");
  fs.writeFileSync(path.join(BIN, "gh"), `#!${process.execPath}
const fs = require("fs");
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ a, hooks: process.env.GIT_CONFIG_COUNT, protocol: process.env.GIT_ALLOW_PROTOCOL, secret: process.env.AETHER_JWT_SECRET }) + "\\n");
const s = fs.readFileSync(${JSON.stringify(state)}, "utf8");
const die = (m, c) => { process.stderr.write(m); process.exit(c); };
if (s === "logout") die("To get started with GitHub CLI, please run:  gh auth login", 4);
if (a[0] === "pr" && a[1] === "view") {
  if (s === "nopr") die('no pull requests found for branch "feature/x"', 1);
  process.stdout.write(JSON.stringify({ number: 12, title: "제목", url: "https://example.com/pull/12", state: s === "merged" ? "MERGED" : "OPEN", isDraft: true, statusCheckRollup: [
    { status: "COMPLETED", conclusion: "SUCCESS" }, { status: "COMPLETED", conclusion: "FAILURE" }, { status: "IN_PROGRESS", conclusion: "" }, { state: "PENDING" }, { state: "ERROR" }, { status: "COMPLETED", conclusion: "SKIPPED" } ] }));
} else if (a[0] === "pr") { if (s === "exists") die("a pull request for branch already exists", 1); process.stdout.write("https://example.com/pull/13\\n"); }
else if (a[1] === "list") process.stdout.write(s === "green" ? "[]" : JSON.stringify([{ databaseId: 77, displayTitle: "test", workflowName: "CI", url: "https://example.com/runs/77" }]));
else process.stdout.write("가".repeat(40000) + "\\u001b[31mError: boom\\u001b[0m\\n");
`, { mode: 0o755 });
  const calls = () => fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const set = (s: string) => fs.writeFileSync(state, s);
  process.env.AETHER_JWT_SECRET = "test-value";

  set("logout");
  eq("로그인하지 않았으면 쓸 수 없음", await g.readProjectPr(repo), { available: false });
  set("nopr");
  eq("PR이 없으면 null", await g.readProjectPr(repo), { available: true, pr: null });
  set("merged");
  eq("합쳐진 PR은 열린 PR이 아니다", await g.readProjectPr(repo), { available: true, pr: null });
  set("open");
  eq("열린 PR과 체크 요약", (await call("GET", "git/pr")).json, { available: true, pr: { number: 12, title: "제목", url: "https://example.com/pull/12", isDraft: true, checks: { total: 6, passed: 2, failed: 2, pending: 2 } } });

  eq("올리지 않은 커밋이 있으면 PR을 만들지 않는다", await keyOf(g.createProjectPr(repo, { title: "t", body: "" })), "routes.project.prPushFirst");
  await g.pushProjectBranch(repo);
  eq("PR 만들기", (await call("POST", "git/pr", { title: "--web", body: "본문\n둘째 줄", draft: true, base: "main" })).json, { ok: true, url: "https://example.com/pull/13" });
  const made = calls().at(-1);
  eq("제목이 옵션으로 읽히지 않게 넘긴다", made.a, ["pr", "create", "--title=--web", "--body=본문\n둘째 줄", "--draft", "--base=main"]);
  check(Number(made.hooks) > 0 && made.protocol === "none" && made.secret === undefined, "gh가 부르는 git도 보호 환경이고 서버 비밀값은 넘기지 않는다", made);
  eq("빈 제목은 400", (await call("POST", "git/pr", { title: "  ", body: "" })).status, 400);
  eq("잘못된 대상 브랜치는 400", (await call("POST", "git/pr", { title: "t", body: "", base: "--web" })).status, 400);
  set("exists");
  eq("이미 있는 PR", await keyOf(g.createProjectPr(repo, { title: "t", body: "" })), "routes.project.prExists");

  set("open");
  const ci = await g.readFailedCiLog(repo);
  check(ci.available && ci.run?.id === 77 && ci.run.title === "CI: test" && ci.truncated, "가장 최근 실패한 실행", ci.available && ci.run);
  check(ci.available && Buffer.byteLength(ci.log) <= 64 * 1024 && ci.log.startsWith("가") && ci.log.endsWith("Error: boom\n") && !ci.log.includes("�"), "로그는 끝 64KB만, 글자를 깨지 않고 색 코드를 뺀다");
  set("green");
  eq("실패한 실행이 없으면 null", await g.readFailedCiLog(repo), { available: true, run: null, log: "", truncated: false });
} finally {
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log(`\nproject_git_remote: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
