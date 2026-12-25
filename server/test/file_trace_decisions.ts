/**
 * 파일을 고친 턴에 사람의 결정과 승인을 잇기(GET /api/review/trace) — 모델 호출 0. 임시 데이터 폴더와 임시 git 저장소만 쓴다.
 * 결정과 승인의 연결, 셸 명령이 고친 턴(턴 스냅샷), 되돌린 구간, 비밀 가림을 본다.
 */
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-why-data-")));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-why-root-")));
process.env.AETHER_DATA_DIR = DATA;
process.env.AETHER_PROJECT_ROOT = ROOT;
process.env.AETHER_ALLOWED_ROOTS = ROOT;
Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" });

const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("file_trace_decisions");
const store = await import("../sessions/persistence");
const snap = await import("../sessions/turnSnapshot");
const express = (await import("express")).default;
const { reviewRouter } = await import("../routes/review");

let pass = 0;
let fail = 0;
function eq(name: string, actual: unknown, expected: unknown) {
  try {
    assert.deepStrictEqual(actual, expected);
    console.log(`  ✅ ${name}`);
    pass++;
  } catch {
    console.log(`  ❌ ${name} — ${JSON.stringify({ actual, expected })?.slice(0, 700)}`);
    fail++;
  }
}
const app = express();
app.use("/api/review", reviewRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const trace = async (id: string, p: string) => {
  const r = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/review/trace?session=${id}&path=${encodeURIComponent(p)}`);
  return (await r.json()) as any;
};

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
const writeMeta = (id: string, meta: object) => fs.writeFileSync(path.join(DATA, id, "meta.json"), JSON.stringify({ id, name: "작업", createdAt: Date.now(), ...meta }));
let n = 0;
function open(provider: string) {
  const id = randomUUID();
  const repo = path.join(ROOT, `my-app-${++n}`);
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  for (const f of ["a.ts", "b.ts"]) fs.writeFileSync(path.join(repo, f), "one\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  fs.mkdirSync(path.join(DATA, id));
  writeMeta(id, { cwd: repo, provider });
  let seq = 0;
  const log = (...events: object[]) => {
    const first = seq + 1;
    for (const e of events) store.appendEvent(id, { seq: ++seq, ts: Date.now(), ...e } as never);
    return first;
  };
  const shot = async () => snap.saveSnapshot(id, seq + 1, (await snap.takeSnapshot(id, repo))!);
  return { id, repo, log, shot, at: (rel: string) => path.join(repo, rel) };
}
const say = (text: string, extra: object = {}) => ({ kind: "user_msg", text, ...extra });
const ask = (id: string, question: string) => ({ kind: "question_request", req: { id, createdAt: 1, questions: [{ question, options: [] }] } });
const answer = (id: string, a: string) => ({ kind: "question_resolved", id, answered: true, answers: [[a]] });
const permit = (id: string, toolUseID: string, toolName: string, extra: object = {}) => ({ kind: "permission_request", req: { id, toolUseID, toolName, input: {}, createdAt: 1, ...extra } });
const resolve = (id: string, decision: "allow" | "deny") => ({ kind: "permission_resolved", id, decision });

// 파일 수정과 셸 명령의 기록 모양 두 벌. 공통 코드는 이것을 중립 사건으로만 읽는다.
const claudeUse = (id: string, name: string, input: object) => ({ kind: "sdk", msg: { type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } } });
const claudeRes = (id: string) => ({ kind: "sdk", msg: { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "o" }] } } });
const item = (method: string, it: object) => ({ kind: "codex", msg: { method, params: { item: it } } });
const WIRES = {
  claude: {
    edit: (id: string, p: string) => [claudeUse(id, "Edit", { file_path: p, old_string: "one", new_string: "two" }), claudeRes(id)],
    shell: (id: string, command: string) => [claudeUse(id, "Bash", { command }), claudeRes(id)],
    done: { kind: "sdk", msg: { type: "result", subtype: "success", is_error: false, result: "" } },
  },
  codex: {
    edit: (id: string, p: string) => ["item/started", "item/completed"].map((m) => item(m, { type: "fileChange", id, status: "completed", changes: [{ path: p, kind: { type: "update", move_path: null }, diff: "@@ -1 +1 @@\n-one\n+two\n" }] })),
    shell: (id: string, command: string) => [item("item/started", { type: "commandExecution", id, command, status: "inProgress" }), item("item/completed", { type: "commandExecution", id, command, status: "completed", exitCode: 0 })],
    done: { kind: "codex", msg: { method: "turn/completed", params: { turn: { id: "t", status: "completed" } } } },
  },
};

for (const [provider, wire] of Object.entries(WIRES)) {
  console.log(`\n=== ${provider} ===`);
  const s = open(provider);
  await s.shot();
  const t1 = s.log(say("a를 고쳐"));
  const d1 = s.log(ask("q1", "어떤 방식?"), answer("q1", "단순하게")) + 1;
  s.log(permit("p1", "e1", "Edit"), ...wire.edit("e1", s.at("a.ts")));
  const p1 = s.log(resolve("p1", "allow"));
  s.log(permit("p2", "x1", "Bash"), ...wire.shell("x1", "npm test"));
  const p2 = s.log(resolve("p2", "allow"));
  s.log(permit("p3", "x9", "Bash"), resolve("p3", "deny"), permit("p4", "x2", "Bash"), ...wire.shell("x2", `cat ${s.at(".env")}`));
  const p4 = s.log(resolve("p4", "allow"));
  fs.writeFileSync(s.at("a.ts"), "two\n");
  s.log(wire.done);
  await s.shot();
  const t2 = s.log(say("b를 고쳐"));
  const d2 = s.log(ask("q2", "이름은?"), answer("q2", "베타")) + 1;
  const cmd = s.log(...wire.shell("x3", "sed b"));
  fs.writeFileSync(s.at("b.ts"), "two\n");
  s.log(wire.done);
  s.log({ kind: "status", status: "completed" });
  sessionManager.restoreFromDisk();

  const a = await trace(s.id, "a.ts");
  eq("고친 턴의 결정이 붙는다", a.entries.map((e: any) => [e.prompt.seq, e.decisions.map((d: any) => [d.question, d.answer, d.source, d.seq])]), [[t1, [["어떤 방식?", "단순하게", "question_card", d1]]]]);
  eq("허용한 도구만, 대상과 순번이 붙는다. 비밀 대상은 가린다", a.entries[0].approvals, [
    { seq: p1, tool: "Edit", target: "a.ts" },
    { seq: p2, tool: "Bash", target: "npm test" },
    { seq: p4, tool: "Bash", redacted: true },
  ]);
  const b = await trace(s.id, "b.ts");
  eq("셸 명령이 고친 턴도 찾고, 앞 턴의 결정은 섞이지 않는다", b.entries.map((e: any) => [e.prompt.seq, e.seq, e.commands.map((c: any) => c.text), e.decisions.map((d: any) => [d.answer, d.seq]), e.approvals]), [[t2, cmd, ["sed b"], [["베타", d2]], undefined]]);
  eq("비밀 파일은 묻지 못한다", (await trace(s.id, ".env")).entries, []);

  // 되감기는 새 순번을 만들지 않고 숨긴 구간만 바꾼다. 앞서 읽어 둔 결과를 다시 쓰면 안 된다.
  const other = open(provider);
  await other.shot();
  other.log(say("a를 고쳐"), ask("q", "색?"), answer("q", "파랑"), ...wire.edit("e", other.at("a.ts")), wire.done);
  await other.shot();
  const h = other.log(say("되돌릴 말"), ask("r", "색?"), answer("r", "빨강"), ...wire.edit("f", other.at("a.ts")), ...wire.shell("g", "sed b"));
  fs.writeFileSync(other.at("b.ts"), "two\n");
  const end = other.log(wire.done);
  sessionManager.restoreFromDisk();
  eq("되돌리기 전에는 두 턴 모두", (await trace(other.id, "a.ts")).entries.map((e: any) => e.decisions[0].answer), ["빨강", "파랑"]);
  eq("되돌리기 전에는 셸 변경도", (await trace(other.id, "b.ts")).entries.length, 1);
  sessionManager.hiddenRangesOf = ((orig) => (id: string) => (id === other.id ? [{ after: h - 1, until: end }] : orig.call(sessionManager, id)))(sessionManager.hiddenRangesOf);
  eq("되돌린 구간의 수정과 결정은 빠진다", (await trace(other.id, "a.ts")).entries.map((e: any) => e.decisions.map((d: any) => d.answer)), [["파랑"]]);
  eq("되돌린 구간의 셸 변경도 빠진다", (await trace(other.id, "b.ts")).entries, []);
}

console.log("\n=== 브리프 질문지의 답 ===");
{
  const s = open("claude");
  s.log(say("브리프"), WIRES.claude.done, { kind: "questionnaire", id: "s", sourceSeq: 1, sourcePart: 0, questions: [{ id: "q", text: "범위는?", kind: "text" }] });
  const t = s.log(say("답", { questionnaireAnswer: { id: "s", answers: { q: { custom: "서버만" } } } }), ...WIRES.claude.edit("e", s.at("a.ts")), WIRES.claude.done);
  sessionManager.restoreFromDisk();
  eq("앞 턴에 나온 질문지라도 답한 턴의 결정으로 붙는다", (await trace(s.id, "a.ts")).entries.map((e: any) => e.decisions.map((d: any) => [d.question, d.answer, d.source, d.seq])), [[["범위는?", "서버만", "brief", t]]]);
}

server.close();
console.log(`\n${fail === 0 ? "✅" : "❌"} file_trace_decisions: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
