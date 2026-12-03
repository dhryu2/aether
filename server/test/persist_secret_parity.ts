/**
 * 저장본 비밀 가림이 provider마다 같은지 본다 — 모델 호출 0.
 * 같은 뜻의 사건(비밀 파일을 읽기, 셸로 읽기, glob으로 읽기, 비밀 파일에 쓰기)을 네 provider의 저장 필터에 넣고,
 * 더미 비밀값이 저장본에 남지 않는지, 일반 파일은 그대로 남는지 비교한다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.AETHER_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "aether-parity-"));
process.env.AETHER_PERSIST_MAX_FIELD_CHARS = "4096";

const { claudeCodec } = await import("../sessions/codec/claude");
const { codexCodec, codexCodecFor } = await import("../sessions/codec/codex");
const { grokCodec } = await import("../sessions/codec/grok");
const { antigravityCodec } = await import("../sessions/codec/antigravity");
type AetherEvent = import("../types").AetherEvent;
type ProviderEventCodec = import("../sessions/codec/types").ProviderEventCodec;

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 300)}`}`);
  cond ? pass++ : fail++;
}

const SECRET = "EXAMPLE_SECRET_VALUE";
let seq = 0;

/** 사건 목록을 필터 하나에 차례로 넣고 저장본 전체를 문자열로 돌려준다. restoreFrom은 재시작 때 기존 기록으로 복원하는 사건이다. */
function run(codec: ProviderEventCodec, events: AetherEvent[], restoreFrom: AetherEvent[] = []): string {
  const f = codec.persistFilter();
  for (const e of restoreFrom) f.restore(e);
  return JSON.stringify(events.map((e) => f.apply(e)));
}

// ── provider별 사건 모양 ──
const claudeEv = (msg: unknown) => ({ seq: ++seq, ts: seq, kind: "sdk", msg }) as AetherEvent;
const claudeUse = (id: string, name: string, input: unknown) =>
  claudeEv({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
const claudeRes = (id: string, text: string, top?: unknown) =>
  claudeEv({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] }, ...(top === undefined ? {} : { tool_use_result: top }) });

const codexItem = (item: unknown) =>
  ({ seq: ++seq, ts: seq, kind: "codex", msg: { method: "item/completed", params: { threadId: "t", turnId: "u", completedAtMs: 1, item } } }) as AetherEvent;
const mcp = (id: string, args: unknown, text: string) =>
  codexItem({ type: "mcpToolCall", id, server: "srv", tool: "read", status: "completed", arguments: args, appContext: null, error: null, result: { content: [{ type: "text", text }], structuredContent: { v: text } } });
const dyn = (id: string, args: unknown, text: string) =>
  codexItem({ type: "dynamicToolCall", id, namespace: null, tool: "read", arguments: args, status: "completed", contentItems: [{ type: "inputText", text }], success: true, durationMs: 1 });
const cmdItem = (command: string, out: string) =>
  codexItem({ type: "commandExecution", id: "c1", command, cwd: "/repo/alpha", processId: null, source: "agent", status: "completed", commandActions: [], aggregatedOutput: out, exitCode: 0, durationMs: 1 });

const grokUp = (sessionUpdate: string, extra: Record<string, unknown>) =>
  ({ seq: ++seq, ts: seq, kind: "grok", msg: { method: "session/update", params: { sessionId: "s", update: { sessionUpdate, ...extra } } } }) as AetherEvent;
// Antigravity는 같은 인자를 args와 rawInput에 두 번 싣는다. 시험은 둘을 함께 만든다.
const agyUp = (sessionUpdate: string, extra: Record<string, unknown>) =>
  ({ seq: ++seq, ts: seq, kind: "antigravity", msg: { method: "session/update", params: { sessionId: "s", update: { sessionUpdate, ...extra } } } }) as AetherEvent;
const agyCall = (id: string, input: unknown) => agyUp("tool_call", { toolCallId: id, name: "read_file", title: "read", args: input, rawInput: input });
const agyDone = (id: string, text: string) =>
  agyUp("tool_call_update", { toolCallId: id, status: "completed", content: [{ type: "content", content: { type: "text", text } }], rawOutput: { output: text } });
const grokCall = (id: string, rawInput: unknown) => grokUp("tool_call", { toolCallId: id, title: "read", rawInput });
const grokDone = (id: string, text: string) =>
  grokUp("tool_call_update", { toolCallId: id, status: "completed", content: [{ type: "content", content: { type: "text", text } }], rawOutput: { out: text } });

// 경로 칸 / glob / 명령 세 입력 모양. 각 provider가 자기 모양으로 같은 뜻을 낸다.
const cases: Array<{ name: string; input: Record<string, unknown>; secret: boolean }> = [
  { name: "경로 칸이 .env", input: { path: "/repo/alpha/.env" }, secret: true },
  { name: "glob이 .env*", input: { path: "/repo/alpha", glob: ".env*" }, secret: true },
  { name: "명령이 .env를 읽음", input: { command: "cat .env" }, secret: true },
  { name: "일반 경로(대조)", input: { path: "/repo/alpha/a.txt" }, secret: false },
];

for (const c of cases) {
  console.log(`\n=== ${c.name} ===`);
  const isCmd = "command" in c.input;
  const codexEvents = () => [isCmd ? cmdItem(String(c.input.command), SECRET) : mcp("m1", c.input, SECRET)];
  const results: Record<string, string> = {
    claude: run(claudeCodec, [claudeUse("u1", isCmd ? "Bash" : "Grep", c.input), claudeRes("u1", SECRET, { stdout: SECRET })]),
    codex: run(codexCodec, codexEvents()),
    ollama: run(codexCodecFor("ollama"), codexEvents()),
    grok: run(grokCodec, [grokCall("g1", c.input), grokDone("g1", SECRET)]),
    antigravity: run(antigravityCodec, [agyCall("a1", c.input), agyDone("a1", SECRET)]),
  };
  if (!isCmd) results.codexDynamic = run(codexCodec, [dyn("d1", c.input, SECRET)]);
  for (const [p, out] of Object.entries(results)) {
    check(c.secret ? !out.includes(SECRET) : out.includes(SECRET), `${p}: ${c.secret ? "비밀 결과가 저장본에 없다" : "일반 결과는 그대로 남는다"}`, out);
  }
}

console.log("\n=== 비밀 파일에 쓰는 본문 ===");
const w = {
  claude: run(claudeCodec, [
    claudeUse("w1", "Write", { file_path: "/repo/alpha/.env", content: SECRET }),
    claudeUse("w2", "Edit", { file_path: "/repo/alpha/.env", old_string: SECRET, new_string: SECRET }),
    claudeUse("w3", "MultiEdit", { file_path: "/repo/alpha/.env", edits: [{ old_string: SECRET, new_string: SECRET }] }),
  ]),
  codex: run(codexCodec, [codexItem({ type: "fileChange", id: "f1", status: "completed", changes: [{ path: "/repo/alpha/.env", kind: { type: "add" }, diff: SECRET }] })]),
  grok: run(grokCodec, [grokCall("g2", { file_path: "/repo/alpha/.env", content: SECRET })]),
  antigravity: run(antigravityCodec, [agyCall("a2", { Path: "/repo/alpha/.env", Content: SECRET })]),
};
for (const [p, out] of Object.entries(w)) check(!out.includes(SECRET), `${p}: 쓰는 본문이 저장본에 없다`, out);
check(run(claudeCodec, [claudeUse("w4", "Write", { file_path: "/repo/alpha/a.txt", content: SECRET })]).includes(SECRET), "claude: 일반 파일에 쓰는 본문은 그대로");

console.log("\n=== Claude tool_use_result 칸 ===");
const top = run(claudeCodec, [claudeUse("t1", "Read", { file_path: "/repo/alpha/.env" }), claudeRes("t1", SECRET, { file: { content: SECRET } })]);
check(!top.includes(SECRET), "비밀 결과일 때 tool_use_result 칸도 가려진다", top);
const topOpen = run(claudeCodec, [claudeUse("t2", "Read", { file_path: "/repo/alpha/a.txt" }), claudeRes("t2", "x", { file: { content: SECRET } })]);
check(topOpen.includes(SECRET), "일반 결과의 tool_use_result 칸은 남는다", topOpen);

console.log("\n=== Grok 재시작 복원 ===");
check(!run(grokCodec, [grokDone("r1", SECRET)], [grokCall("r1", { path: "/repo/alpha/.env" })]).includes(SECRET), "저장된 호출로 restore한 새 필터가 이어 온 결과를 가린다");
check(run(grokCodec, [grokDone("r2", SECRET)], [grokCall("r2", { path: "/repo/alpha/a.txt" })]).includes(SECRET), "일반 호출은 복원해도 결과가 남는다");

console.log("\n=== Antigravity 재시작 복원 ===");
check(!run(antigravityCodec, [agyDone("r3", SECRET)], [agyCall("r3", { Path: "/repo/alpha/.env" })]).includes(SECRET), "저장된 호출로 restore한 새 필터가 이어 온 결과를 가린다");
check(run(antigravityCodec, [agyDone("r4", SECRET)], [agyCall("r4", { Path: "/repo/alpha/a.txt" })]).includes(SECRET), "일반 호출은 복원해도 결과가 남는다");

console.log("\n=== Grok 위치 목록 ===");
const viaLoc = run(grokCodec, [grokUp("tool_call", { toolCallId: "l1", title: "read", locations: [{ path: "/repo/alpha/.env" }] }), grokDone("l1", SECRET)]);
check(!viaLoc.includes(SECRET), "경로가 locations에만 있어도 결과가 가려진다", viaLoc);

console.log(`\n${fail === 0 ? "✅" : "❌"} persist_secret_parity: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
