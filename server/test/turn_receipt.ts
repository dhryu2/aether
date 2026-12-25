/**
 * 턴 영수증(GET /api/review/:id/turn, /turn/diff) — 모델 호출 0. 임시 데이터 폴더와 임시 git 저장소만 쓴다.
 * 턴 범위, 셸 명령이 바꾼 파일(턴 스냅샷), 실패 명령, 남은 할 일, 비밀 파일 가림을 다섯 provider의 기록 모양으로 본다.
 */
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-receipt-data-")));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-receipt-root-")));
process.env.AETHER_DATA_DIR = DATA;
process.env.AETHER_PROJECT_ROOT = ROOT;
process.env.AETHER_ALLOWED_ROOTS = ROOT;
Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" });

const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("turn_receipt");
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
    console.log(`  ❌ ${name} — ${JSON.stringify({ actual, expected })?.slice(0, 600)}`);
    fail++;
  }
}

const app = express();
app.use("/api/review", reviewRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/review`;
const get = async (url: string) => {
  const r = await fetch(base + url);
  return { status: r.status, json: (await r.json()) as any };
};
const turn = (id: string, q = "") => get(`/${id}/turn${q}`);
const diff = (id: string, seq: number, p: string) => get(`/${id}/turn/diff?seq=${seq}&path=${encodeURIComponent(p)}`);
const paths = (r: { json: any }) => r.json.changedFiles.map((f: any) => [f.path, f.source]);
const lines = (r: { json: any }) => (r.json.edits[0]?.hunks ?? []).flatMap((h: any) => h.lines).filter((l: string) => /^[+-]/.test(l));

// ── provider별 기록 모양. 셸 명령 하나와 턴 종료만 다르다. ──
type Wire = { shell: (id: string, command: string, failed?: boolean) => object[]; done: object };
const codexItem = (method: string, item: object) => ({ kind: "codex", msg: { method, params: { item } } });
const acp = (kind: string, update: object) => ({ kind, msg: { method: "session/update", params: { update } } });
const claudeUse = (id: string, name: string, input: object) => ({ kind: "sdk", msg: { type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } } });
const claudeRes = (id: string, failed = false) => ({ kind: "sdk", msg: { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "o", ...(failed ? { is_error: true } : {}) }] } } });
const codexWire: Wire = {
  shell: (id, command, failed) => [
    codexItem("item/started", { type: "commandExecution", id, command, status: "inProgress" }),
    codexItem("item/completed", { type: "commandExecution", id, command, status: failed ? "failed" : "completed", exitCode: failed ? 1 : 0, aggregatedOutput: "o" }),
  ],
  done: { kind: "codex", msg: { method: "turn/completed", params: { turn: { id: "t", status: "completed" } } } },
};
const WIRES: Record<string, Wire> = {
  claude: { shell: (id, command, failed) => [claudeUse(id, "Bash", { command }), claudeRes(id, failed)], done: { kind: "sdk", msg: { type: "result", subtype: "success", is_error: false, result: "" } } },
  codex: codexWire,
  ollama: codexWire,
  grok: {
    shell: (id, command, failed) => [
      acp("grok", { sessionUpdate: "tool_call", toolCallId: id, title: "run_terminal_command", kind: "execute", rawInput: { command } }),
      acp("grok", { sessionUpdate: "tool_call_update", toolCallId: id, status: failed ? "failed" : "completed", content: { type: "text", text: "o" } }),
    ],
    done: { kind: "grok", msg: { method: "session/prompt_result", params: { stopReason: "end_turn" } } },
  },
  antigravity: {
    shell: (id, command, failed) => [
      acp("antigravity", { sessionUpdate: "tool_call", toolCallId: id, name: "run_command", kind: "execute", title: command, rawInput: { CommandLine: command } }),
      acp("antigravity", { sessionUpdate: "tool_call_update", toolCallId: id, name: "run_command", kind: "execute", title: command, status: failed ? "failed" : "completed", rawInput: { CommandLine: command }, rawOutput: "o" }),
    ],
    done: { kind: "antigravity", msg: { method: "session/prompt_result", params: { stopReason: "end_turn" } } },
  },
};

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
let n = 0;
/** 저장소 하나와 그 위의 세션 하나. 다른 세션과 폴더가 겹치지 않게 매번 새로 만든다. */
function open(provider: string, meta: object = {}) {
  const id = randomUUID();
  const repo = path.join(ROOT, `my-app-${++n}`);
  fs.mkdirSync(repo);
  const put = (rel: string, text: string) => fs.writeFileSync(path.join(repo, rel), text);
  git(repo, "init", "-q", "-b", "main");
  for (const f of ["a.txt", "b.txt", "c.txt", "old.txt"]) put(f, "one\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  fs.mkdirSync(path.join(DATA, id), { recursive: true });
  fs.writeFileSync(path.join(DATA, id, "meta.json"), JSON.stringify({ id, cwd: repo, provider, name: `${provider} 작업`, createdAt: Date.now(), ...meta }));
  let seq = 0;
  const log = (events: object[], ts?: number) => { for (const e of events) store.appendEvent(id, { seq: ++seq, ts: ts ?? Date.now(), ...e } as never); };
  /** 사용자 말. 실제 서버처럼 말 직전의 폴더를 찍는다. */
  const say = async (text: string, opts: { snapshot?: boolean; shared?: boolean } = {}) => {
    if (opts.snapshot !== false) snap.saveSnapshot(id, seq + 1, (await snap.takeSnapshot(id, repo, { shared: opts.shared }))!);
    log([{ kind: "user_msg", text }]);
    return seq;
  };
  return { id, repo, put, log, say, wire: WIRES[provider] };
}

console.log("\n=== 다섯 provider: 턴 범위와 셸 명령이 바꾼 파일 ===");
const all = Object.keys(WIRES).map((p) => ({ provider: p, s: open(p) }));
const seqs = new Map<string, { t1: number; t2: number; t3: number }>();
for (const { provider, s } of all) {
  const t1 = await s.say("a를 고쳐");
  s.put("a.txt", "two\n");
  s.log([...s.wire.shell("x1", "sed a"), { kind: "todo_list", items: [{ text: "문서 쓰기", status: "pending" }, { text: "a 고치기", status: "completed" }] }, s.wire.done]);
  const t2 = await s.say("b를 고쳐");
  s.put("b.txt", "two\n");
  s.put("new.txt", "fresh\n");
  fs.rmSync(path.join(s.repo, "old.txt"));
  s.log([...s.wire.shell("x2", "sed b"), ...s.wire.shell("x3", "npm test", true), s.wire.done]);
  const t3 = await s.say("설명해 줘");
  s.log([s.wire.done]);
  seqs.set(provider, { t1, t2, t3 });
}
sessionManager.restoreFromDisk();
for (const { provider, s } of all) {
  const { t1, t2, t3 } = seqs.get(provider)!;
  const [r1, r2, r3, latest] = await Promise.all([turn(s.id, `?seq=${t1}`), turn(s.id, `?seq=${t2}`), turn(s.id, `?seq=${t3}`), turn(s.id)]);
  eq(`${provider}: 첫 턴은 자기가 바꾼 파일만`, [r1.json.snapshot, paths(r1)], ["used", [["a.txt", "snapshot"]]]);
  eq(`${provider}: 다음 턴에 앞 턴의 변경이 섞이지 않는다`, paths(r2), [["b.txt", "snapshot"], ["new.txt", "snapshot"], ["old.txt", "snapshot"]]);
  eq(`${provider}: 턴의 처음과 끝, 지시 원문`, [r2.json.turnSeq, r2.json.endSeq, r2.json.prompt], [t2, t3 - 1, { text: "b를 고쳐", seq: t2 }]);
  eq(`${provider}: 실패한 명령은 그 턴에만`, [r1, r2, r3].map((r) => r.json.failedCommands.map((c: any) => c.text)), [[], ["npm test"], []]);
  eq(`${provider}: 끝나지 않은 할 일은 다음 턴에도 남는다`, [r1, r2].map((r) => r.json.openTodos.map((t: any) => t.text)), [["문서 쓰기"], ["문서 쓰기"]]);
  eq(`${provider}: 도구를 쓰지 않은 턴은 바뀐 파일이 없다`, r3.json.changedFiles, []);
  eq(`${provider}: seq가 없으면 가장 최근에 끝난 턴`, latest.json.turnSeq, t3);
  const [db, dn, dd] = await Promise.all([diff(s.id, t2, "b.txt"), diff(s.id, t2, "new.txt"), diff(s.id, t2, "old.txt")]);
  eq(`${provider}: 셸 변경의 diff는 스냅샷에서 온다`, [db.json.source, lines(db)], ["snapshot", ["-one", "+two"]]);
  eq(`${provider}: 새 파일과 지운 파일`, [dn.json.edits[0].isCreate, lines(dn), dd.json.edits[0].isDelete, lines(dd)], [true, ["+fresh"], true, ["-one"]]);
  eq(`${provider}: 이 턴에서 바뀌지 않은 파일은 묻지 못한다`, (await diff(s.id, t2, "a.txt")).status, 400);
}

console.log("\n=== 기록 우선, 비밀 가림 ===");
const s = open("claude");
const SECRET = "DUMMY=example";
const e1 = await s.say("고쳐");
s.put("a.txt", "two\n");
s.put(".env", SECRET);
s.put(".env.local", SECRET);
s.log([
  claudeUse("w1", "Edit", { file_path: path.join(s.repo, "a.txt"), old_string: "one", new_string: "two" }), claudeRes("w1"),
  claudeUse("w2", "Write", { file_path: path.join(s.repo, ".env"), content: SECRET }), claudeRes("w2"),
  claudeUse("w3", "Edit", { file_path: path.join(s.repo, "c.txt"), old_string: "one", new_string: "x" }), claudeRes("w3", true), // 실패한 수정
  ...s.wire.shell("w4", "cp"), s.wire.done,
]);
const e2 = await s.say("커밋해");
s.put("c.txt", "two\n");
git(s.repo, "add", "a.txt", "c.txt");
git(s.repo, "commit", "-qm", "work");
s.log([...s.wire.shell("w5", "git commit"), s.wire.done]);
const e3 = await s.say("지금 하는 일");
s.log(s.wire.shell("w6", "sleep"));
sessionManager.restoreFromDisk();
const r = await turn(s.id, `?seq=${e1}`);
eq("같은 파일이 기록과 스냅샷에 모두 있으면 기록 한 줄", r.json.changedFiles.map((f: any) => [f.path, f.source, !!f.redacted]), [["a.txt", "record", false], [".env", "record", true], [".env.local", "snapshot", true]]);
const da = await diff(s.id, e1, path.join(s.repo, "a.txt"));
eq("기록이 있으면 기록의 diff. 절대 경로로 물어도 된다", [da.json.source, da.json.path, lines(da)], ["record", "a.txt", ["-one", "+two"]]);
const hidden = [await diff(s.id, e1, ".env"), await diff(s.id, e1, ".env.local")];
eq("비밀 파일은 내용 없이 가린다", hidden.map((d) => d.json.edits), [[{ kind: "edit", path: ".env", redacted: true }], [{ kind: "edit", path: ".env.local", redacted: true }]]);
eq("응답 어디에도 비밀 값이 없다", JSON.stringify([r.json, ...hidden.map((d) => d.json)]).includes(SECRET), false);
eq("턴 안에서 고치고 커밋한 파일도 나온다. 앞 턴의 수정을 커밋만 한 파일은 빠진다", paths(await turn(s.id, `?seq=${e2}`)), [["c.txt", "snapshot"]]);
eq("커밋한 변경의 diff", lines(await diff(s.id, e2, "c.txt")), ["-one", "+two"]);
eq("지금 도는 턴은 최근 완료 턴이 아니다", (await turn(s.id)).json.turnSeq, e2);
eq("도는 턴도 순번으로는 읽는다", (await turn(s.id, `?seq=${e3}`)).status, 200);

console.log("\n=== 스냅샷을 쓸 수 없는 경우 ===");
const late = open("codex");
const l1 = await late.say("고쳐");
late.log([...late.wire.shell("x", "make"), late.wire.done], Date.now() - 60_000);
late.put("a.txt", "사람이 나중에\n");
const none = open("grok");
const n1 = await none.say("고쳐", { snapshot: false });
none.put("a.txt", "two\n");
none.log([...none.wire.shell("x", "make"), none.wire.done]);
const shared = open("claude");
const h1 = await shared.say("고쳐", { shared: true });
shared.put("a.txt", "two\n");
shared.log([...shared.wire.shell("x", "make"), shared.wire.done]);
sessionManager.restoreFromDisk();
eq("턴이 끝난 뒤 사람이 고친 파일은 뺀다", [(await turn(late.id, `?seq=${l1}`)).json.snapshot, paths(await turn(late.id, `?seq=${l1}`))], ["used", []]);
eq("스냅샷이 없으면 없다고 알린다", [(await turn(none.id, `?seq=${n1}`)).json.snapshot, paths(await turn(none.id, `?seq=${n1}`))], ["none", []]);
eq("다른 세션이 함께 일한 폴더면 이 턴의 변경이라고 말하지 않는다", [(await turn(shared.id, `?seq=${h1}`)).json.snapshot, paths(await turn(shared.id, `?seq=${h1}`))], ["shared", []]);

console.log("\n=== 되돌린 구간과 잘못된 요청 ===");
const rw = open("claude", { hiddenRanges: [{ after: 4, until: 8 }] });
await rw.say("남긴 말", { snapshot: false }); // 1~4
rw.log([...rw.wire.shell("x", "ok"), rw.wire.done]);
const gone = await rw.say("되돌린 말", { snapshot: false }); // 5~8
rw.log([...rw.wire.shell("y", "bad", true), rw.wire.done]);
sessionManager.restoreFromDisk();
eq("되돌린 말은 턴이 아니다", [(await turn(rw.id, `?seq=${gone}`)).status, (await turn(rw.id)).json.turnSeq, (await turn(rw.id)).json.failedCommands], [404, 1, []]);
eq("사용자 말이 아닌 순번 404, 잘못된 순번 400, 없는 세션 404", [(await turn(rw.id, "?seq=2")).status, (await turn(rw.id, "?seq=0")).status, (await turn(randomUUID())).status], [404, 400, 404]);

console.log("\n=== 지운 이름이 남은 곳(요청할 때만) ===");
const lo = open("claude");
lo.put("legacyWidget.ts", "export {}\n");
lo.put("main.ts", 'import "./legacyWidget";\n');
git(lo.repo, "add", "-A");
git(lo.repo, "commit", "-qm", "more");
const o1 = await lo.say("지워");
fs.rmSync(path.join(lo.repo, "legacyWidget.ts"));
lo.log([...lo.wire.shell("x", "rm legacyWidget.ts"), lo.wire.done]);
sessionManager.restoreFromDisk();
const [plain, withLeft] = [await turn(lo.id, `?seq=${o1}`), await turn(lo.id, `?seq=${o1}&leftovers=1`)];
eq("기본 응답에는 없다", "leftovers" in plain.json, false);
eq("leftovers=1이면 아직 남은 곳을 찾는다", withLeft.json.leftovers.map((l: any) => [l.name, l.hits.map((h: any) => h.path)]), [["legacyWidget", ["main.ts"]]]);

server.close();
console.log(`\n${fail === 0 ? "✅" : "❌"} turn_receipt: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
