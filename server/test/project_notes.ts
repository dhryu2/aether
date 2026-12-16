/**
 * 프로젝트 메모 라우트(GET/PUT /api/project/:id/notes) — 모델 호출 0. 임시 데이터 폴더만 쓴다.
 * 빈 응답, 저장·재조회 왕복, 작업 복사본 세션과 원본 공유, 상한·빈 항목 400, 프로젝트 폴더에 파일이 안 생김을 본다.
 */
import assert from "node:assert";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-notes-data-")));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-notes-root-")));
process.env.AETHER_DATA_DIR = DATA;
process.env.AETHER_PROJECT_ROOT = ROOT;

const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("project_notes");
const store = await import("../sessions/persistence");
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
function newSession(cwd: string, workspaceSource?: string): string {
  const id = randomUUID();
  fs.mkdirSync(path.join(DATA, id), { recursive: true });
  fs.writeFileSync(path.join(DATA, id, "meta.json"), JSON.stringify({ id, cwd, workspaceSource, provider: "claude", name: "메모", createdAt: Date.now() - 1000 }));
  store.appendEvent(id, { seq: 1, ts: Date.now(), kind: "status", status: "completed" } as never);
  return id;
}

const source = path.join(ROOT, "my-app");
const copy = path.join(ROOT, "my-app-copy");
const other = path.join(ROOT, "other-app");
for (const d of [source, copy, other]) fs.mkdirSync(d, { recursive: true });
const sourceId = newSession(source);
const copyId = newSession(copy, source);
const otherId = newSession(other);
sessionManager.restoreFromDisk();

const app = express();
app.use(express.json({ limit: "256kb" })); // 운영 기본값(AETHER_BODY_LIMIT)과 같게
app.use("/api/project", projectRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/project`;
const get = async (id: string) => {
  const r = await fetch(`${base}/${id}/notes`);
  return { status: r.status, json: (await r.json()) as any };
};
const put = async (id: string, body: unknown) => {
  const r = await fetch(`${base}/${id}/notes`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as any };
};
const todo = (text: string, id: string = randomUUID()) => ({ id, text, done: false });

console.log("\n=== 처음엔 비어 있다 ===");
{
  const r = await get(sourceId);
  eq("200", r.status, 200);
  eq("빈 메모", [r.json.markdown, r.json.todos, r.json.updatedAt], ["", [], 0]);
  check(/^[0-9a-f]{24}$/.test(r.json.projectKey), "projectKey는 24자 해시", r.json.projectKey);
  check(!JSON.stringify(r.json).includes(ROOT), "응답에 절대 경로가 없다");
}

console.log("\n=== 저장·재조회 ===");
{
  const t1 = { id: "a1", text: "첫 일", done: true };
  const w = await put(sourceId, { markdown: "# 메모\n내용", todos: [t1, todo("둘째")] });
  eq("PUT 200", w.status, 200);
  check(w.json.updatedAt > 0, "updatedAt 기록");
  const r = await get(sourceId);
  eq("왕복", [r.json.markdown, r.json.todos[0], r.json.todos.length], ["# 메모\n내용", t1, 2]);
  eq("다른 프로젝트는 비어 있다", (await get(otherId)).json.markdown, "");
}

console.log("\n=== 작업 복사본은 원본과 같은 메모 ===");
{
  const c = await get(copyId);
  eq("복사본이 원본 메모를 본다", [c.json.markdown, c.json.projectKey], ["# 메모\n내용", (await get(sourceId)).json.projectKey]);
  await put(copyId, { markdown: "복사본에서 고침", todos: [] });
  eq("원본에도 반영", (await get(sourceId)).json.markdown, "복사본에서 고침");
}

console.log("\n=== 잘못된 본문 400 ===");
{
  const before = (await get(sourceId)).json.markdown;
  const bad: [string, unknown][] = [
    ["markdown 50,001자", { markdown: "가".repeat(50_001), todos: [] }],
    ["todos 201개", { markdown: "", todos: Array.from({ length: 201 }, (_, i) => todo(`일 ${i}`)) }],
    ["빈 text", { markdown: "", todos: [todo("")] }],
    ["공백뿐인 text", { markdown: "", todos: [todo("   ")] }],
    ["500자 초과 text", { markdown: "", todos: [todo("a".repeat(501))] }],
    ["빈 id", { markdown: "", todos: [todo("x", "")] }],
    ["65자 id", { markdown: "", todos: [todo("x", "i".repeat(65))] }],
    ["done이 불리언 아님", { markdown: "", todos: [{ id: "a", text: "x", done: "yes" }] }],
    ["markdown 없음", { todos: [] }],
    ["todos가 배열 아님", { markdown: "", todos: "x" }],
  ];
  for (const [name, body] of bad) eq(`${name} → 400`, (await put(sourceId, body)).status, 400);
  eq("경계값(50,000자·200개)은 통과", (await put(sourceId, { markdown: "a".repeat(50_000), todos: Array.from({ length: 200 }, (_, i) => todo(`일 ${i}`)) })).status, 200);
  await put(sourceId, { markdown: before, todos: [] });
  eq("거절된 요청은 저장을 바꾸지 않는다", (await get(sourceId)).json.markdown, before);
  eq("없는 세션 404", (await get(randomUUID())).status, 404);
}

console.log("\n=== 프로젝트 폴더는 건드리지 않는다 ===");
{
  eq("원본 폴더가 비어 있다", fs.readdirSync(source), []);
  eq("복사본 폴더가 비어 있다", fs.readdirSync(copy), []);
  const dir = path.join(DATA, "project-notes");
  const files = fs.readdirSync(dir);
  check(files.length === 1 && files.every((f) => /^[0-9a-f]{24}\.json$/.test(f)), "저장한 프로젝트(원본·복사본 공유)마다 JSON 하나, 임시 파일 없음", files);
  eq("파일 권한 0600", fs.statSync(path.join(dir, files[0])).mode & 0o777, 0o600);
  fs.writeFileSync(path.join(dir, files[0]), "{깨진");
  const broken = (await Promise.all([get(sourceId), get(otherId)])).filter((r) => r.json.updatedAt === 0);
  check(broken.length >= 1 && broken[0].status === 200, "깨진 JSON은 빈 메모로 읽는다");
}

server.close();
console.log(`\n${fail === 0 ? "✅" : "❌"} project_notes: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
