/**
 * 프로젝트 「실행」 탭 라우트(GET/PUT /commands, POST/DELETE /commands/run) — 모델 호출 0. 임시 데이터 폴더만 쓴다.
 * 저장 왕복, package.json·Makefile 자동 감지, 성공·실패 종료 코드, 출력 상한, 시간 초과, 중단, 동시 실행 409, 비밀 환경변수 차단을 본다.
 */
import assert from "node:assert";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-cmds-data-")));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-cmds-root-")));
process.env.AETHER_DATA_DIR = DATA;
process.env.AETHER_AUTH_MODE = "off"; // 셸에서 물려받은 password 모드면 고위험 경로가 재확인을 요구한다
process.env.AETHER_PROJECT_ROOT = ROOT;
process.env.AETHER_JWT_SECRET = "test-secret-must-not-leak";

const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("project_commands");
const store = await import("../sessions/persistence");
const express = (await import("express")).default;
const { projectRouter } = await import("../routes/project");
const { projectCommandRunner } = await import("../sessions/projectCommands");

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
function newSession(cwd: string): string {
  const id = randomUUID();
  fs.mkdirSync(path.join(DATA, id), { recursive: true });
  fs.writeFileSync(path.join(DATA, id, "meta.json"), JSON.stringify({ id, cwd, provider: "claude", name: "실행", createdAt: Date.now() - 1000 }));
  store.appendEvent(id, { seq: 1, ts: Date.now(), kind: "status", status: "completed" } as never);
  return id;
}

const proj = path.join(ROOT, "my-app");
fs.mkdirSync(proj, { recursive: true });
fs.writeFileSync(path.join(proj, "package.json"), JSON.stringify({ scripts: { build: "x", "test:unit": "y", "bad name;rm": "z" } }));
fs.writeFileSync(path.join(proj, "Makefile"), ".PHONY: all\nall:\n\techo a\nlint: all\n\techo b\nVAR := 1\n");
const bare = path.join(ROOT, "bare-app");
fs.mkdirSync(bare, { recursive: true });
fs.writeFileSync(path.join(bare, "package.json"), "{깨진");
const id = newSession(proj);
const bareId = newSession(bare);
sessionManager.restoreFromDisk();

const app = express();
app.use(express.json({ limit: "256kb" }));
app.use("/api/project", projectRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/project`;
const call = async (sid: string, method: string, suffix: string, body?: unknown) => {
  const r = await fetch(`${base}/${sid}/commands${suffix}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as any };
};
const run = (sid: string, command: string) => call(sid, "POST", "/run", { command });

console.log("\n=== 저장·조회 왕복 ===");
{
  const r = await call(id, "GET", "");
  eq("처음엔 저장 목록이 비어 있다", [r.status, r.json.saved], [200, []]);
  check(/^[0-9a-f]{24}$/.test(r.json.projectKey), "projectKey는 24자 해시");
  const items = [{ id: "a1", name: "시험", command: "npm test" }];
  eq("PUT 200", (await call(id, "PUT", "", { saved: items })).status, 200);
  eq("왕복", (await call(id, "GET", "")).json.saved, items);
  const files = fs.readdirSync(path.join(DATA, "project-commands"));
  check(files.length === 1 && /^[0-9a-f]{24}\.json$/.test(files[0]), "JSON 하나, 임시 파일 없음", files);
  eq("파일 권한 0600", fs.statSync(path.join(DATA, "project-commands", files[0])).mode & 0o777, 0o600);
  eq("프로젝트 폴더에는 새 파일이 없다", fs.readdirSync(proj).sort(), ["Makefile", "package.json"]);
}

console.log("\n=== 잘못된 본문 400 ===");
{
  const ok = { id: "a", name: "n", command: "c" };
  const bad: [string, unknown][] = [
    ["51개", { saved: Array.from({ length: 51 }, (_, i) => ({ ...ok, id: `i${i}` })) }],
    ["빈 id", { saved: [{ ...ok, id: "" }] }],
    ["65자 id", { saved: [{ ...ok, id: "i".repeat(65) }] }],
    ["공백뿐인 이름", { saved: [{ ...ok, name: "  " }] }],
    ["81자 이름", { saved: [{ ...ok, name: "n".repeat(81) }] }],
    ["공백뿐인 명령", { saved: [{ ...ok, command: "  " }] }],
    ["501자 명령", { saved: [{ ...ok, command: "c".repeat(501) }] }],
    ["개행 명령", { saved: [{ ...ok, command: "a\nb" }] }],
    ["saved 없음", {}],
  ];
  for (const [name, body] of bad) eq(`${name} → 400`, (await call(id, "PUT", "", body)).status, 400);
  eq("거절된 요청은 저장을 바꾸지 않는다", (await call(id, "GET", "")).json.saved.length, 1);
  eq("실행: 빈 명령 400", (await run(id, "  ")).status, 400);
  eq("실행: 개행 400", (await run(id, "a\nb")).status, 400);
  eq("없는 세션 404", (await call(randomUUID(), "GET", "")).status, 404);
}

console.log("\n=== 자동 감지 ===");
{
  const s = (await call(id, "GET", "")).json.suggested as { name: string; command: string; source: string }[];
  eq("package.json scripts(위험한 이름 제외)", s.filter((x) => x.source === "package.json").map((x) => x.command), ["npm run build", "npm run test:unit"]);
  eq("Makefile 타겟(.PHONY·변수 제외)", s.filter((x) => x.source === "Makefile").map((x) => x.command), ["make all", "make lint"]);
  eq("깨진 package.json은 빈 목록", (await call(bareId, "GET", "")).json.suggested, []);
}

console.log("\n=== 실행 ===");
{
  const ok = await run(id, `node -e "console.log('ok')"`);
  check(ok.status === 200 && ok.json.exitCode === 0 && ok.json.output.trim() === "ok" && !ok.json.timedOut && !ok.json.cancelled, "성공 실행", ok.json);
  const bad = await run(id, `node -e "console.error('boom');process.exit(2)"`);
  check(bad.json.exitCode === 2 && bad.json.output.includes("boom"), "실패 종료 코드 2와 stderr 수집", bad.json);
  const big = await run(id, `node -e "process.stdout.write('x'.repeat(200000))"`);
  check(big.json.truncated === true && big.json.output.length === 64 * 1024, "출력 64KB 상한", big.json.output?.length);
  const env = await run(id, `node -e "console.log(process.env.AETHER_JWT_SECRET === undefined ? 'hidden' : 'LEAK')"`);
  eq("AETHER_JWT_SECRET은 명령 환경에 없다", env.json.output.trim(), "hidden");
  const cwd = await run(id, `node -e "console.log(process.cwd())"`);
  eq("작업 폴더는 세션 폴더", fs.realpathSync(cwd.json.output.trim()), fs.realpathSync(proj));
}

console.log("\n=== 시간 초과 ===");
{
  projectCommandRunner.timeoutMs = 300;
  const r = await run(id, `node -e "setTimeout(()=>{},30000)"`);
  check(r.json.timedOut === true && r.json.cancelled === false && r.json.durationMs < 5000, "시간 초과로 끝난다", r.json);
  projectCommandRunner.timeoutMs = 60_000;
}

console.log("\n=== 중단·동시 실행 ===");
{
  const p = run(id, `node -e "setTimeout(()=>{},30000)"`);
  await new Promise((r) => setTimeout(r, 400));
  const g = await call(id, "GET", "");
  check(typeof g.json.running?.command === "string", "실행 중이면 GET에 running이 있다", g.json.running);
  eq("동시 실행은 409", (await run(id, "echo hi")).status, 409);
  const d = await call(id, "DELETE", "/run");
  eq("DELETE → cancelled true", d.json, { ok: true, cancelled: true });
  const r = await p;
  check(r.json.cancelled === true && r.json.timedOut === false, "중단된 결과", r.json);
  eq("끝나면 running이 없다", (await call(id, "GET", "")).json.running, undefined);
  eq("실행 중이 아닐 때 DELETE는 cancelled false", (await call(id, "DELETE", "/run")).json.cancelled, false);
  const again = await run(id, "echo again");
  eq("중단 뒤 다시 실행된다", again.json.exitCode, 0);
}

console.log("\n=== 감지 보안·동시 상한·세션 삭제 ===");
{
  const evil = path.join(ROOT, "evil-app");
  fs.mkdirSync(evil, { recursive: true });
  fs.writeFileSync(path.join(evil, "package.json"), JSON.stringify({ scripts: { "-rf": "x", ok: "y" } }));
  fs.writeFileSync(path.join(evil, "Makefile"), "-x:\n\techo\ngood:\n\techo\n");
  const { detectSuggestedCommands } = await import("../sessions/projectCommands");
  eq("-로 시작하는 이름은 버린다", detectSuggestedCommands(evil).map((x) => x.command), ["npm run ok", "make good"]);
  const outside = path.join(ROOT, "outside.json");
  fs.writeFileSync(outside, JSON.stringify({ scripts: { leak: "x" } }));
  const linked = path.join(ROOT, "linked-app");
  fs.mkdirSync(linked, { recursive: true });
  fs.symlinkSync(outside, path.join(linked, "package.json"));
  eq("package.json이 링크면 읽지 않는다", detectSuggestedCommands(linked), []);
  const fifoDir = path.join(ROOT, "fifo-app");
  fs.mkdirSync(fifoDir, { recursive: true });
  const { spawnSync } = await import("node:child_process");
  spawnSync("mkfifo", [path.join(fifoDir, "Makefile")]);
  eq("FIFO Makefile은 멈추지 않고 건너뛴다", detectSuggestedCommands(fifoDir), []);

  const { MAX_CONCURRENT_RUNS, ProjectCommandRunner } = await import("../sessions/projectCommands");
  const r = new ProjectCommandRunner();
  const ps = Array.from({ length: MAX_CONCURRENT_RUNS }, (_, i) => r.run(`s${i}`, proj, `node -e "setTimeout(()=>{},30000)"`));
  let status = 0;
  try { r.run("extra", proj, "echo hi"); } catch (e) { status = (e as { status?: number }).status ?? 0; }
  eq("전역 동시 실행 상한을 넘으면 409", status, 409);
  r.disposeAll();
  await Promise.all(ps);

  const del = newSession(proj);
  sessionManager.restoreFromDisk();
  const pr = projectCommandRunner.run(del, proj, `node -e "setTimeout(()=>{},30000)"`);
  await new Promise((res) => setTimeout(res, 300));
  sessionManager.delete(del);
  const out = await pr;
  check(out.cancelled === true, "세션을 지우면 실행 중 명령도 중단된다", out);
}

server.close();
console.log(`\n${fail === 0 ? "✅" : "❌"} project_commands: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
