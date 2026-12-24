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
  check(big.json.truncated === false && big.json.output.length === 200000, "상한 안의 출력은 그대로", big.json.output?.length);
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
  projectCommandRunner.timeoutMs = 1_800_000;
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

console.log("\n=== 실시간 출력 구독 ===");
{
  const { ProjectCommandRunner, MAX_OUTPUT_BYTES, MAX_KEPT_RESULTS } = await import("../sessions/projectCommands");
  type Ev = import("../../shared/project").ProjectCommandStreamEvent;
  eq("기본 시간 초과는 30분", new ProjectCommandRunner().timeoutMs, 1_800_000);
  const until = async (cond: () => boolean) => { for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setTimeout(r, 10)); };
  const textOf = (evs: Ev[]) => evs.map((e) => (e.type === "chunk" ? e.text : e.type === "snapshot" ? (e.running?.output ?? "") : "")).join("");
  const script = (name: string, body: string) => {
    fs.writeFileSync(path.join(proj, name), body);
    return `node ${name}`;
  };

  const r = new ProjectCommandRunner();
  const early: Ev[] = [];
  r.subscribe("k", () => { throw new Error("구독자 오류"); });
  r.subscribe("k", (e) => early.push(e));
  eq("실행 전 snapshot은 대기 상태", early, [{ type: "snapshot" }]);
  // "한"(3바이트)을 둘로 나눠 쓰고 그 사이에 stderr를 끼운다. go 파일이 생길 때까지 끝나지 않는다.
  const cmd = script("split.js", `const fs=require("fs");const b=Buffer.from("한글");
process.stdout.write("a");process.stdout.write(b.subarray(0,1));
setTimeout(()=>process.stderr.write("E"),100);
setTimeout(()=>process.stdout.write(b.subarray(1)),200);
setInterval(()=>{if(fs.existsSync("go")){process.stdout.write("z");process.exit(0)}},20);`);
  const p = r.run("k", proj, cmd);
  await until(() => textOf(early).includes("글"));
  eq("청크 경계에서 나뉜 한글이 깨지지 않는다", textOf(early), "aE한글");
  const late: Ev[] = [];
  const off = r.subscribe("k", (e) => late.push(e));
  check(late[0]?.type === "snapshot" && late[0].running?.output === "aE한글" && late[0].running.command === cmd, "중간에 붙으면 누적 출력부터", late[0]);
  fs.writeFileSync(path.join(proj, "go"), "");
  const out = await p;
  eq("이어지는 청크에 빠짐·중복이 없다", [textOf(late), textOf(early), out.output], ["aE한글z", "aE한글z", "aE한글z"]);
  eq("done에 결과가 담긴다", late.at(-1), { type: "done", result: out });
  off();
  const after: Ev[] = [];
  r.subscribe("k", (e) => after.push(e));
  eq("끝난 뒤 붙으면 마지막 결과", after, [{ type: "snapshot", result: out }]);
  fs.rmSync(path.join(proj, "go"));

  const c: Ev[] = [];
  const pc = r.run("c", proj, script("hang.js", `process.stdout.write("start");setTimeout(()=>{},30000);`));
  r.subscribe("c", (e) => c.push(e));
  await until(() => textOf(c).includes("start"));
  r.cancel("c");
  const stopped = await pc;
  check(stopped.cancelled && stopped.output === "start" && c.at(-1)?.type === "done", "중간 취소도 done과 출력이 온다", stopped);

  // 뒤쪽만 남기는 상한: 3바이트 글자 중간에서 잘려도 깨지지 않는다.
  const big = await r.run("big", proj, script("big.js", `for(let i=0;i<40;i++)process.stdout.write("가".repeat(5000));process.stdout.write("END");`));
  check(
    big.truncated && Buffer.byteLength(big.output) <= MAX_OUTPUT_BYTES && Buffer.byteLength(big.output) > MAX_OUTPUT_BYTES - 3 && /^가+END$/.test(big.output),
    "출력은 마지막 256KB",
    [big.truncated, Buffer.byteLength(big.output), big.output.slice(0, 5)],
  );

  for (let i = 0; i < MAX_KEPT_RESULTS; i++) await r.run(`keep${i}`, proj, "true");
  const gone: Ev[] = [];
  r.subscribe("k", (e) => gone.push(e));
  eq("남기는 결과 수에 상한이 있다", gone, [{ type: "snapshot" }]);
}

console.log("\n=== 설정 파일 감지 ===");
{
  const { detectSuggestedCommands } = await import("../sessions/projectCommands");
  const make = (name: string, files: Record<string, string>) => {
    const dir = path.join(ROOT, name);
    fs.mkdirSync(dir, { recursive: true });
    for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), body);
    return detectSuggestedCommands(dir).map((x) => x.command);
  };
  eq("Cargo.toml", make("rs-app", { "Cargo.toml": "[package]\n" }), ["cargo test", "cargo check", "cargo build"]);
  eq("go.mod", make("go-app", { "go.mod": "module example\n" }), ["go test ./...", "go build ./..."]);
  eq(
    "pyproject.toml",
    make("py-app", { "pyproject.toml": '[project]\nname = "x"\n[project.scripts]\nserve = "a:b"\n"my-tool" = "a:c"\n"bad;rm" = "a:d"\n-x = "a:e"\n[tool.poetry.scripts] # 표\nworker = "a:f"\n[tool.other]\nno = "a:g"\n' }),
    ["pytest", "serve", "my-tool", "poetry run worker"],
  );
  eq(
    "justfile",
    make("just-app", {
      justfile: [
        "set shell := ['sh']", "version := '1'", "export A := 'b'", "alias b := build", "import 'x.just'", "mod sub",
        "# 주석", "build: deps", "    echo nested:", "@quiet:", "deps:", "greet name='a:b':", "need name:", "many +files:", "opt *args:", "expr x=(\"a\" + \"b\"):",
        "_hidden:", "[private]", "secret:", "[group('a')]", "shown:",
      ].join("\n"),
    }),
    ["just build", "just quiet", "just deps", "just greet", "just opt", "just expr", "just shown"],
  );
}

server.close();
console.log(`\n${fail === 0 ? "✅" : "❌"} project_commands: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
