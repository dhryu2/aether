/**
 * 작업 복사본의 시작 브랜치와 준비·정리 설정 시험. 모델 호출 0. 임시 저장소만 쓴다.
 */
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-bootstrap-")));
const ROOT = path.join(TMP, "root");
fs.mkdirSync(ROOT);
process.env.AETHER_DATA_DIR = path.join(TMP, "data");
fs.mkdirSync(process.env.AETHER_DATA_DIR);
process.env.AETHER_AUTH_MODE = "off";
process.env.AETHER_PROJECT_ROOT = ROOT;
process.env.AETHER_ALLOWED_ROOTS = ROOT;
process.env.AETHER_WORKTREE_DIR = path.join(TMP, "copies");
process.env.GIT_CONFIG_GLOBAL = path.join(TMP, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = Test\n\temail = test@example.com\n");

const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("worktree_bootstrap");
const { config } = await import("../config");
const store = await import("../sessions/persistence");
const ws = await import("../sessions/isolatedWorkspace");
const wc = await import("../sessions/worktreeConfig");
const { projectNotesKey } = await import("../sessions/projectNotes");
const { __registerProviderForTest } = await import("../providers/registry");
const mock = await import("./support/mockProvider");
__registerProviderForTest(mock.mockEntry);
const express = (await import("express")).default;
const { projectRouter } = await import("../routes/project");
const { sessionsRouter } = await import("../routes/sessions");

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
const throws = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };
const notices = (id: string) => store.readRecentEvents(id).filter((e) => e.kind === "notice" && String((e as { notice?: string }).notice).startsWith("workspace_setup")) as unknown as { notice: string; detail: string }[];

check(config.worktreeDir.startsWith(TMP), "복사본 폴더가 임시 폴더다", config.worktreeDir);
if (!config.worktreeDir.startsWith(TMP)) process.exit(1);

const repo = path.join(ROOT, "my-app");
fs.mkdirSync(path.join(repo, "sub"), { recursive: true });
git(repo, "init", "-q", "-b", "main");
fs.writeFileSync(path.join(repo, ".gitignore"), ".env*\nlocal/\nmade.txt\n");
fs.writeFileSync(path.join(repo, "main.txt"), "main\n");
fs.writeFileSync(path.join(repo, "sub", "s.txt"), "s\n");
git(repo, "add", "-A");
git(repo, "commit", "-qm", "init");
git(repo, "switch", "-qc", "feature/x");
fs.writeFileSync(path.join(repo, "x.txt"), "x\n");
fs.symlinkSync(TMP, path.join(repo, "linked"));
git(repo, "add", "-A");
git(repo, "commit", "-qm", "x");
git(repo, "switch", "-q", "main");
fs.writeFileSync(path.join(repo, ".env"), "NAME=value\n", { mode: 0o600 });
fs.mkdirSync(path.join(repo, "local", ".git"), { recursive: true });
fs.writeFileSync(path.join(repo, "local", "conf"), "c\n");
fs.writeFileSync(path.join(repo, "local", ".git", "config"), "x\n");
fs.writeFileSync(path.join(TMP, "outside.txt"), "outside\n");
fs.symlinkSync(path.join(TMP, "outside.txt"), path.join(repo, "local", "link"));
fs.symlinkSync(path.join(TMP, "outside.txt"), path.join(repo, ".env.link"));

const app = express();
app.use(express.json());
app.use("/api/project", projectRouter);
app.use("/api/sessions", sessionsRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
async function call(method: string, url: string, body?: object) {
  const r = await fetch(`${origin}${url}`, { method, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  return { status: r.status, json: (await r.json()) as any };
}
const setupUrl = `/api/project/folder/worktree-setup`;
const getSetup = async () => (await call("GET", `${setupUrl}?path=${encodeURIComponent(repo)}`)).json;
const start = (o: object = {}) => sessionManager.start({ cwd: repo, provider: mock.MOCK_PROVIDER, isolateWorkspace: true, ...o });

try {
  console.log("\n=== 시작 브랜치 ===");
  {
    const id = randomUUID();
    const c = ws.prepareIsolatedWorkspace(repo, id, "일", { baseRef: "feature/x" });
    check(fs.existsSync(path.join(c.cwd, "x.txt")), "고른 브랜치의 파일이 있다");
    check(git(c.cwd, "branch", "--show-current").startsWith("aether/"), "복사본은 자기 브랜치에서 일한다");
    eq("원 폴더의 브랜치는 그대로다", git(repo, "branch", "--show-current"), "main");
    eq("갓 만든 복사본은 반영할 것이 없다", (await ws.workspaceCopyState(c.cwd, repo)).needsApply, false);
    fs.writeFileSync(path.join(c.cwd, "main.txt"), "edited\n");
    check((await ws.workspaceCopyState(c.cwd, repo)).needsApply, "고치면 반영할 것이 생긴다");
    ws.applyIsolatedWorkspace(c.cwd, repo);
    eq("반영은 고친 파일만 옮기고 시작 브랜치의 파일은 옮기지 않는다", [fs.readFileSync(path.join(repo, "main.txt"), "utf8"), fs.existsSync(path.join(repo, "x.txt"))], ["edited\n", false]);
    git(repo, "checkout", "-q", "--", "main.txt");
    ws.discardIsolatedWorkspace(c.cwd, repo, { force: true });
    const plain = ws.prepareIsolatedWorkspace(repo, randomUUID());
    check(!fs.existsSync(path.join(plain.cwd, "x.txt")), "고르지 않으면 지금 HEAD에서 시작한다");
    ws.discardIsolatedWorkspace(plain.cwd, repo, { force: true });
    for (const bad of ["nope", "--help", "HEAD~1", "@{-1}", "", "a b"]) check(throws(() => ws.prepareIsolatedWorkspace(repo, randomUUID(), undefined, { baseRef: bad })), `쓸 수 없는 시작점 거절: ${JSON.stringify(bad)}`);
    const wrong = await call("POST", "/api/sessions", { cwd: repo, provider: mock.MOCK_PROVIDER, baseBranch: "feature/x" });
    eq("복사본이 아니면 시작 브랜치를 받지 않는다", wrong.status, 400);
    const made = await call("POST", "/api/sessions", { cwd: repo, provider: mock.MOCK_PROVIDER, isolateWorkspace: true, baseBranch: "feature/x" });
    check(made.status === 201 && fs.existsSync(path.join(made.json.cwd, "x.txt")), "세션 만들기로도 고른 브랜치에서 시작한다", made);
    if (made.status === 201) await call("DELETE", `/api/sessions/${made.json.id}`);
    eq("없는 브랜치면 400", (await call("POST", "/api/sessions", { cwd: repo, provider: mock.MOCK_PROVIDER, isolateWorkspace: true, baseBranch: "nope" })).status, 400);
  }

  console.log("\n=== 저장소의 제안은 실행하지 않는다 ===");
  const ran = path.join(TMP, "suggested-ran");
  fs.mkdirSync(path.join(repo, ".aether"));
  fs.writeFileSync(path.join(repo, ".aether", "worktree.json"), JSON.stringify({ copyPaths: [".env"], setupCommand: `touch '${ran}'`, teardownCommand: `touch '${ran}'` }));
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "suggest");
  {
    const got = await getSetup();
    eq("제안으로만 보인다", [got.saved, got.suggested.setupCommand], [null, `touch '${ran}'`]);
    const s = await start();
    check(!fs.existsSync(path.join(s.cwd, ".env")) && !fs.existsSync(ran), "복사도 명령도 하지 않았다");
    eq("알림도 없다", notices(s.id).length, 0);
    await sessionManager.discardWorkspace(s.id, true);
    check(!fs.existsSync(ran) && !fs.existsSync(s.cwd), "버릴 때도 제안한 명령은 돌지 않는다");
    sessionManager.delete(s.id, { purge: true });
  }

  console.log("\n=== 설정 검사와 저장 ===");
  for (const p of ["../x", "a/../../x", "/etc/passwd", ".git/config", "sub/.GIT/hooks", ".git./config", "C:\\x", "..\\x", ".", ""]) {
    eq(`거절: ${JSON.stringify(p)}`, (await call("PUT", setupUrl, { path: repo, copyPaths: [p] })).status, 400);
  }
  eq("줄바꿈이 든 명령 거절", (await call("PUT", setupUrl, { path: repo, copyPaths: [], setupCommand: "a\nb" })).status, 400);
  eq("500자가 넘는 명령 거절", (await call("PUT", setupUrl, { path: repo, copyPaths: [], setupCommand: "a".repeat(501) })).status, 400);
  const torn = path.join(TMP, "torn");
  const good = { copyPaths: [".env", "local", ".env.link", "missing"], setupCommand: "cat .env > made.txt && echo done", teardownCommand: `cat made.txt > '${torn}'; exit 3` };
  eq("저장 200", (await call("PUT", setupUrl, { path: repo, ...good })).status, 200);
  eq("저장한 값을 읽는다", (await getSetup()).saved, good);
  eq("파일 권한은 0600", fs.statSync(path.join(config.dataDir, "worktree-setup", `${projectNotesKey(repo)}.json`)).mode & 0o777, 0o600);

  console.log("\n=== 승인한 설정 실행 ===");
  {
    const s = await start();
    eq("파일을 복사하고 명령이 그것을 읽었다", [fs.readFileSync(path.join(s.cwd, ".env"), "utf8"), fs.readFileSync(path.join(s.cwd, "made.txt"), "utf8")], ["NAME=value\n", "NAME=value\n"]);
    eq("폴더 안의 링크와 .git은 뺀다", fs.readdirSync(path.join(s.cwd, "local")), ["conf"]);
    check(!fs.existsSync(path.join(s.cwd, ".env.link")), "링크는 복사하지 않는다");
    const n = notices(s.id);
    check(n.length === 1 && n[0].notice === "workspace_setup_failed" && n[0].detail.includes(".env.link, missing"), "못 가져온 파일을 대화에 알린다", n);
    check(!fs.existsSync(ran), "저장소가 제안한 명령은 여전히 돌지 않는다");
    fs.writeFileSync(path.join(s.cwd, "main.txt"), "work\n");
    let refused = false;
    try { await sessionManager.discardWorkspace(s.id); } catch { refused = true; }
    check(refused && fs.existsSync(s.cwd) && !fs.existsSync(torn), "거절되는 버리기는 정리 명령도 돌리지 않는다");
    await sessionManager.discardWorkspace(s.id, true);
    eq("버리기 직전에 정리 명령이 돌았다", fs.readFileSync(torn, "utf8"), "NAME=value\n");
    check(!fs.existsSync(s.cwd), "정리 명령이 실패해도 복사본은 버린다");
    sessionManager.delete(s.id, { purge: true });
    fs.rmSync(torn);
  }
  {
    // 복사본 쪽에 커밋된 링크를 따라 밖에 쓰지 않는다.
    fs.mkdirSync(path.join(repo, "linked"));
    fs.writeFileSync(path.join(repo, "linked", "planted"), "p\n");
    wc.writeWorktreeSetup(repo, { copyPaths: ["linked/planted"] });
    const s = await start({ baseBranch: "feature/x" });
    check(!fs.existsSync(path.join(TMP, "planted")), "복사본의 링크를 지나 밖에 쓰지 않는다");
    await call("DELETE", `/api/sessions/${s.id}`);
    fs.rmSync(path.join(repo, "linked"), { recursive: true });
  }
  {
    wc.writeWorktreeSetup(repo, { copyPaths: [], setupCommand: "echo 이유 >&2; exit 7", teardownCommand: `touch '${torn}'` });
    const s = await start();
    const n = notices(s.id);
    check(n[0]?.notice === "workspace_setup_failed" && n[0].detail.includes("7") && n[0].detail.includes("이유"), "실패하면 종료 코드와 출력을 알리고 세션은 시작한다", n);
    await call("DELETE", `/api/sessions/${s.id}`);
    check(fs.existsSync(torn) && !fs.existsSync(s.cwd), "세션을 지울 때도 정리 명령이 돈다");
    fs.rmSync(torn);
    wc.writeWorktreeSetup(repo, { copyPaths: [], setupCommand: "pwd > ../where.txt" });
    const sub = await start({ cwd: path.join(repo, "sub") });
    eq("하위 폴더에는 저장소 맨 위의 설정이 섞이지 않는다", notices(sub.id).length, 0);
    wc.writeWorktreeSetup(path.join(repo, "sub"), { copyPaths: [], setupCommand: "pwd > ../made.txt" });
    const sub2 = await start({ cwd: path.join(repo, "sub") });
    eq("하위 폴더의 명령은 복사본의 같은 하위 폴더에서 돈다", fs.readFileSync(path.join(sub2.cwd, "made.txt"), "utf8").trim(), path.join(sub2.cwd, "sub"));
    for (const x of [sub, sub2]) await call("DELETE", `/api/sessions/${x.id}`);
  }
  {
    const t0 = Date.now();
    const r = await wc.runWorktreeCommand("sleep 30 & sleep 30", TMP, 300);
    check(r.timedOut && !r.ok && Date.now() - t0 < 5000, "시간을 넘긴 명령은 끊는다", r);
    const pidFile = path.join(TMP, "stubborn.pid");
    await wc.runWorktreeCommand(`(trap '' TERM; exec sleep 30) & echo $! > '${pidFile}'; wait`, TMP, 300);
    await new Promise((r) => setTimeout(r, 100));
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    check(!alive(Number(fs.readFileSync(pidFile, "utf8"))), "끄라는 신호를 무시하는 자식도 남기지 않는다");
    const bg = await wc.runWorktreeCommand("sleep 5 & echo ok", TMP, 3000);
    check(bg.ok && bg.output === "ok", "뒤에 남긴 프로그램 때문에 기다리지 않는다", bg);
    process.env.AETHER_JWT_SECRET = "test-value";
    eq("서버 비밀값은 명령에 넘기지 않는다", (await wc.runWorktreeCommand('echo "[$AETHER_JWT_SECRET]"', TMP, 3000)).output, "[]");
  }
  {
    wc.writeWorktreeSetup(repo, { copyPaths: [], setupCommand: "true" });
    const before = fs.readdirSync(config.worktreeDir).length;
    let threw = false;
    try { await start({ resume: "형식이 틀린 값" }); } catch { threw = true; }
    check(threw && fs.readdirSync(config.worktreeDir).length === before, "세션을 못 만들면 복사본도 남기지 않는다", fs.readdirSync(config.worktreeDir));
  }
} finally {
  server.close();
  for (const s of sessionManager.all()) sessionManager.delete(s.id, { purge: true });
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log(`\nworktree_bootstrap: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
