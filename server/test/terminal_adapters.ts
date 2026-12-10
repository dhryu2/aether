/**
 * 터미널 뷰 어댑터 검증 — 실제 CLI 없이 실행 인자·환경과 기록 변환만 본다.
 * 변환 결과는 그 provider의 codec으로 정규화해, 대화 중 저장된 사건과 같은 모양으로 읽히는지도 확인한다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.AETHER_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "aether-termadapt-"));
// 부모 세션에서 물려받았을 수 있는 값. 어댑터가 지워야 한다.
process.env.CLAUDECODE = "1";
process.env.CLAUDE_CODE_ENTRYPOINT = "cli";

const { claudeTerminal, claudeHistoryFrom } = await import("../providers/claude/terminal");
const { grokTerminal, grokHistoryFrom } = await import("../providers/grok/terminal");
const { antigravityTerminal, antigravityHistoryFrom } = await import("../providers/antigravity/terminal");
const { claudeCodec } = await import("../sessions/codec/claude");
const { grokCodec } = await import("../sessions/codec/grok");
const { antigravityCodec } = await import("../sessions/codec/antigravity");
const { TerminalCursorLostError } = await import("../providers/types");
type TerminalLaunchOptions = import("../providers/types").TerminalLaunchOptions;
type TerminalHistory = import("../providers/types").TerminalHistory;
type ProviderEventCodec = import("../sessions/codec/types").ProviderEventCodec;
type AetherEvent = import("../types").AetherEvent;
type PermissionMode = import("../../shared/http").PermissionMode;

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 500)}`}`);
  cond ? pass++ : fail++;
}

const opts = (permissionMode: PermissionMode, extra: Partial<TerminalLaunchOptions> = {}): TerminalLaunchOptions => ({
  sessionId: "s1",
  resumeKey: "11111111-2222-4333-8444-555566667777",
  cwd: "/repo/alpha",
  permissionMode,
  ...extra,
});
const MODES: PermissionMode[] = ["manual", "edits", "auto", "full"];
const has = (args: string[], ...seq: string[]) => args.some((_, i) => seq.every((s, j) => args[i + j] === s));

/** 변환 결과를 정규화한 AgentEvent 종류 순서. 라이브 전용 사건이 섞이면 따로 센다. */
function kindsOf(codec: ProviderEventCodec, h: TerminalHistory) {
  const events = h.events.map((body, i) => ({ seq: i + 1, ts: i + 1, ...body }) as AetherEvent);
  return { types: events.flatMap((e) => codec.normalize(e).map((a) => a.type)), liveOnly: events.filter((e) => codec.isLiveOnly(e)).length };
}

// ── Claude ──
console.log("Claude launch");
{
  const launches = await Promise.all(MODES.map((m) => claudeTerminal.launch(opts(m, { model: "haiku", effort: "low" }))));
  const flat = launches.map((l) => l.args);
  check(flat.every((a) => has(a, "--resume", "11111111-2222-4333-8444-555566667777") && has(a, "--model", "haiku") && has(a, "--effort", "low")), "A1 이어가기 키·모델·effort 인자");
  check(has(flat[0], "--permission-mode", "manual") && has(flat[1], "--permission-mode", "acceptEdits") && has(flat[2], "--permission-mode", "auto") && flat[3].includes("--dangerously-skip-permissions"), "A1 모드 넷");
  const env = launches[0].env;
  check(env.DISABLE_AUTOUPDATER === "1" && env.CLAUDECODE === undefined && env.CLAUDE_CODE_ENTRYPOINT === undefined, "A1 자동 업데이트 끔, 부모 세션 변수·접속 이름표 없음");
  const bare = (await claudeTerminal.launch(opts("manual"))).args;
  check(!bare.includes("--model") && !bare.includes("--effort"), "A1 모델·effort가 없으면 인자도 없다");
}
console.log("Claude history");
{
  const m = (type: "user" | "assistant", uuid: string, message: unknown, parent: string | null = null) => ({ type, uuid, session_id: "sid", message, parent_tool_use_id: parent, parent_agent_id: null }) as never;
  const msgs = [
    m("user", "u1", { role: "user", content: "빌드해줘" }),
    m("assistant", "a1", { role: "assistant", content: [{ type: "text", text: "네" }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] }),
    m("user", "u2", { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "a.txt" }] }),
    m("user", "u3", { role: "user", content: [{ type: "text", text: "다시" }] }),
    m("assistant", "a2", { role: "assistant", content: [{ type: "text", text: "완료" }] }),
  ];
  const all = claudeHistoryFrom(msgs);
  check(all.cursor === "a2" && all.events.length === 5, "A2 커서는 마지막 uuid, since 없으면 전부", all);
  check(all.events[0].kind === "user_msg" && (all.events[0] as { text: string }).text === "빌드해줘" && all.events[3].kind === "user_msg" && (all.events[3] as { text: string }).text === "다시", "A2 사람 글은 user_msg(문자열·글 블록 모두)");
  check(all.events[2].kind === "sdk" && all.events[1].kind === "sdk", "A2 도구 결과와 모델 답은 sdk");
  const after = claudeHistoryFrom(msgs, "u2");
  check(after.events.length === 2 && after.cursor === "a2", "A2 since 이후만", after);
  check(claudeHistoryFrom(msgs, "a2").events.length === 0, "A2 since가 마지막이면 빈 목록");
  let lost = false;
  try { claudeHistoryFrom(msgs, "nope"); } catch (e) { lost = e instanceof TerminalCursorLostError; }
  check(lost, "A2 없는 since는 TerminalCursorLostError");
  check(claudeHistoryFrom([], undefined).cursor === "", "A2 빈 기록의 커서는 빈 문자열");
  const sub = claudeHistoryFrom([m("user", "x1", { content: "하위" }, "tool-1")]);
  check(sub.events[0].kind === "sdk", "A2 하위 에이전트 메시지는 사람 글이 아니다");
  const k = kindsOf(claudeCodec, all);
  check(k.liveOnly === 0 && k.types.join() === "user_text,text,tool_call,tool_result,user_text,text", "A9 Claude 정규화 순서·라이브 전용 0건", k);
}

// ── Grok · Antigravity 공통 ACP 기록 ──
const upd = (update: Record<string, unknown>) => ({ sessionId: "sid-1", update });
const replay = [
  upd({ sessionUpdate: "available_commands_update", availableCommands: [] }),
  upd({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "파일 " } }),
  upd({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "확인해줘" } }),
  upd({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "먼저 " } }),
  upd({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "읽자" } }),
  upd({ sessionUpdate: "tool_call", toolCallId: "tc-1", title: "run_command", kind: "execute", rawInput: { command: "ls" } }),
  upd({ sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "completed", content: { type: "text", text: "a.txt" } }),
  upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "확인" } }),
  upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: " 완료" } }),
  upd({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "고마워" } }),
  upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "천만에요" } }),
];
const wantTypes = ["user_text", "turn_started", "tool_call", "tool_result", "reasoning", "text", "turn_completed", "user_text", "turn_started", "text", "turn_completed"];

for (const [label, kind, historyFrom, codec] of [
  ["Grok", "grok", grokHistoryFrom, grokCodec],
  ["Antigravity", "antigravity", antigravityHistoryFrom, antigravityCodec],
] as const) {
  console.log(`${label} history`);
  const h = historyFrom(replay);
  const methods = h.events.map((e) => (e.kind === "user_msg" ? "user_msg" : ((e as { msg: { method: string; params: { update?: { sessionUpdate: string } } } }).msg.params.update?.sessionUpdate ?? (e as { msg: { method: string } }).msg.method)));
  check(h.cursor === "2", "A4 커서는 사람 말 묶음 수", h.cursor);
  check((h.events[0] as { text: string }).text === "파일 확인해줘" && h.events.every((e) => e.kind === "user_msg" || e.kind === kind), `A4 사람 말 조각은 이어 붙고 kind는 ${kind}`);
  check(
    methods.join() === "user_msg,session/prompt_started,tool_call,tool_call_update,agent_thought,agent_message,session/prompt_result,user_msg,session/prompt_started,agent_message,session/prompt_result",
    "A4 조각은 한 건으로, 턴은 시작·끝 사건으로 감싼다",
    methods,
  );
  const merged = h.events.find((e) => e.kind !== "user_msg" && (e as { msg: { params: { update?: { sessionUpdate: string } } } }).msg.params?.update?.sessionUpdate === "agent_message") as { msg: { params: { update: { content: { text: string } } } } };
  check(merged.msg.params.update.content.text === "확인 완료", "A4 답 조각이 이어 붙는다");
  const rest = historyFrom(replay, "1");
  check(rest.events.length === 4 && (rest.events[0] as { text: string }).text === "고마워", "A4 since 이후 턴만", rest.events.length);
  check(historyFrom(replay, "2").events.length === 0 && historyFrom([], "").cursor === "0", "A4 since가 끝이면 빈 목록, 빈 기록 커서 0");
  let lost = false;
  try { historyFrom(replay, "3"); } catch (e) { lost = e instanceof TerminalCursorLostError; }
  check(lost, "A4 기록이 since보다 적으면 TerminalCursorLostError");
  const k = kindsOf(codec, h);
  check(k.liveOnly === 0 && k.types.join() === wantTypes.join(), `A9 ${label} 정규화 순서·라이브 전용 0건`, k);
}

// ── Grok launch ──
console.log("Grok launch");
{
  const launches = await Promise.all(MODES.map((m) => grokTerminal.launch(opts(m, { model: "m1", effort: "high" }))));
  const flat = launches.map((l) => l.args);
  check(flat.every((a) => has(a, "-r", "11111111-2222-4333-8444-555566667777") && has(a, "-m", "m1") && has(a, "--reasoning-effort", "high") && !a.includes("--fork-session")), "A3 -r·모델·effort, fork 없음");
  check(
    has(flat[0], "--permission-mode", "default", "--sandbox", "workspace") && has(flat[1], "--permission-mode", "acceptEdits") && has(flat[2], "--permission-mode", "auto") && flat[3].includes("--always-approve") && !flat[3].includes("--permission-mode"),
    "A3 모드 넷",
  );
  const env = launches[0].env;
  check(env.GROK_DISABLE_AUTOUPDATER === "1" && env.GROK_TELEMETRY_ENABLED === "0", "A3 업데이트·관측 끄기 env");
}

// ── Antigravity launch ──
console.log("Antigravity launch");
{
  const launches = await Promise.all(MODES.map((m) => antigravityTerminal.launch(opts(m, { model: "m1", effort: "high" }))));
  const flat = launches.map((l) => l.args);
  check(flat.every((a) => has(a, "--conversation", "11111111-2222-4333-8444-555566667777") && has(a, "--model", "m1")), "A7 --conversation·모델");
  check(flat.every((a) => !a.includes("high") && !a.some((x) => /effort/i.test(x))), "A7 effort 인자 없음");
  check(flat[0].length === 4 && has(flat[1], "--mode", "accept-edits") && has(flat[2], "--mode", "auto") && flat[3].includes("--dangerously-skip-permissions"), "A7 모드 넷(manual은 인자 없음)");
  check(launches[0].env.AGY_CLI_DISABLE_AUTO_UPDATE === "1", "A7 자동 업데이트 끔");
}

console.log(`\n${fail === 0 ? "✅" : "❌"} terminal_adapters: ${pass} 통과, ${fail} 실패`);
process.exit(fail === 0 ? 0 : 1);
