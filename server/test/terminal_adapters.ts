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
const { codexLaunchArgs, codexHistoryFrom, createCodexTerminal } = await import("../codex/terminal");
const { ollamaServices } = await import("../providers/ollama/services");
const { codexCodec } = await import("../sessions/codec/codex");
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
  check(flat.every((a) => has(a, "--resume", "11111111-2222-4333-8444-555566667777") && has(a, "--model", "haiku") && has(a, "--effort", "low")), "이어가기 키·모델·effort 인자");
  check(has(flat[0], "--permission-mode", "manual") && has(flat[1], "--permission-mode", "acceptEdits") && has(flat[2], "--permission-mode", "auto") && flat[3].includes("--dangerously-skip-permissions"), "모드 넷");
  const env = launches[0].env;
  check(env.DISABLE_AUTOUPDATER === "1" && env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN === "1" && env.CLAUDECODE === undefined && env.CLAUDE_CODE_ENTRYPOINT === undefined, "자동 업데이트·전체 화면 끔, 부모 세션 변수·접속 이름표 없음");
  const bare = (await claudeTerminal.launch(opts("manual"))).args;
  check(!bare.includes("--model") && !bare.includes("--effort"), "모델·effort가 없으면 인자도 없다");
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
  check(all.cursor.startsWith("a2@") && all.events.length === 7, "커서는 마지막 uuid와 시각, since 없으면 전부", all);
  check(all.events[0].kind === "user_msg" && (all.events[0] as { text: string }).text === "빌드해줘" && all.events[4].kind === "user_msg" && (all.events[4] as { text: string }).text === "다시", "사람 글은 user_msg(문자열·글 블록 모두)");
  check(all.events[2].kind === "sdk" && all.events[1].kind === "sdk" && (all.events[3] as { msg: { type: string } }).msg.type === "result" && (all.events.at(-1) as { msg: { type: string } }).msg.type === "result", "도구 결과와 모델 답은 sdk, 다음 사람 글 앞과 끝에 성공 결과를 합성해 턴을 닫는다");
  const after = claudeHistoryFrom(msgs, "u2");
  check(after.events.length === 3 && after.cursor.startsWith("a2@"), "since 이후만", after);
  check(claudeHistoryFrom(msgs, "a2").events.length === 0, "since가 마지막이면 빈 목록");
  let lost = false;
  try { claudeHistoryFrom(msgs, "nope"); } catch (e) { lost = e instanceof TerminalCursorLostError; }
  check(lost, "없는 since는 TerminalCursorLostError");
  check(claudeHistoryFrom(msgs, all.cursor).events.length === 0, "uuid@시각 커서도 읽는다");
  check(claudeHistoryFrom([], undefined).cursor === "", "빈 기록의 커서는 빈 문자열");
  {
    // 압축으로 커서 uuid가 사라진 기록: 커서 시각 이후만 가져오고 압축 요약 글은 뺀다
    const t = (x: unknown, ts: number) => ({ ...(x as object), timestamp: new Date(ts).toISOString() }) as never;
    const squashed = [
      t(m("user", "s0", { role: "user", content: "This session is being continued from a previous conversation that ran out of context.\n요약" }), 2000),
      t(m("user", "n1", { role: "user", content: "압축 뒤 말" }), 2100),
      t(m("assistant", "n2", { role: "assistant", content: [{ type: "text", text: "답" }] }), 2200),
    ];
    const got = claudeHistoryFrom(squashed, "gone@1500");
    check(got.events[0].kind === "user_msg" && (got.events[0] as { text: string }).text.startsWith("This session is being continued") && got.events.length === 5, "압축 경계로 사라진 커서는 시각 이후를 가져오고 요약 글은 남긴다", got);
    const old = [t(m("user", "o1", { role: "user", content: "보존된 옛 말" }), 1000), ...squashed];
    check(!JSON.stringify(claudeHistoryFrom(old, "gone@1500").events).includes("보존된 옛 말"), "시각 이전 메시지는 메시지마다 걸러 다시 가져오지 않는다");
    let lost2 = false;
    try { claudeHistoryFrom(squashed, "gone@9000"); } catch (e) { lost2 = e instanceof TerminalCursorLostError; }
    check(lost2, "시각 이후 메시지도 없으면 여전히 TerminalCursorLostError");
  }
  const sub = claudeHistoryFrom([m("user", "x1", { content: "하위" }, "tool-1")]);
  check(sub.events[0].kind === "sdk", "하위 에이전트 메시지는 사람 글이 아니다");
  const localCmd = claudeHistoryFrom([
    m("user", "lc1", { role: "user", content: "<command-name>/compact</command-name>" }),
    m("user", "lc2", { role: "user", content: "<local-command-stdout>compacted</local-command-stdout>" }),
  ]);
  check(localCmd.events.length === 0, "CLI 로컬 명령 태그는 사람 말풍선으로 가져오지 않는다", localCmd.events);
  const k = kindsOf(claudeCodec, all);
  check(k.liveOnly === 0 && k.types.join() === "user_text,text,tool_call,tool_result,turn_completed,user_text,text,turn_completed", "Claude 정규화 순서·라이브 전용 0건", k);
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
const wantTypes = ["user_text", "turn_started", "reasoning", "tool_call", "tool_result", "text", "turn_completed", "user_text", "turn_started", "text", "turn_completed"];

for (const [label, kind, historyFrom, codec] of [
  ["Grok", "grok", grokHistoryFrom, grokCodec],
  ["Antigravity", "antigravity", antigravityHistoryFrom, antigravityCodec],
] as const) {
  console.log(`${label} history`);
  const h = historyFrom(replay);
  const methods = h.events.map((e) => (e.kind === "user_msg" ? "user_msg" : ((e as { msg: { method: string; params: { update?: { sessionUpdate: string } } } }).msg.params.update?.sessionUpdate ?? (e as { msg: { method: string } }).msg.method)));
  check(h.cursor === "c10", "커서는 대화 내용 알림 개수(c<N>)", h.cursor);
  check((h.events[0] as { text: string }).text === "파일 확인해줘" && h.events.every((e) => e.kind === "user_msg" || e.kind === kind), `사람 말 조각은 이어 붙고 kind는 ${kind}`);
  check(
    methods.join() === "user_msg,session/prompt_started,agent_thought,tool_call,tool_call_update,agent_message,session/prompt_result,user_msg,session/prompt_started,agent_message,session/prompt_result",
    "조각은 한 건으로, 도구 호출 앞 생각·설명의 시간순을 보존하고 턴은 시작·끝 사건으로 감싼다",
    methods,
  );
  const merged = h.events.find((e) => e.kind !== "user_msg" && (e as { msg: { params: { update?: { sessionUpdate: string } } } }).msg.params?.update?.sessionUpdate === "agent_message") as { msg: { params: { update: { content: { text: string } } } } };
  check(merged.msg.params.update.content.text === "확인 완료", "답 조각이 이어 붙는다");
  const split = historyFrom([replay[1], upd({ sessionUpdate: "available_commands_update", availableCommands: [] }), upd({ sessionUpdate: "session_info_update", title: "t" }), replay[2]]);
  check(split.cursor === "c2" && (split.events[0] as { text: string }).text === "파일 확인해줘", "무시하는 알림이 사람 말 조각 사이에 끼어도 말이 쪼개지지 않는다", split.cursor);
  const rest = historyFrom(replay, "1");
  check(rest.events.length === 4 && (rest.events[0] as { text: string }).text === "고마워", "since 이후 턴만", rest.events.length);
  check(historyFrom(replay, "2").events.length === 0 && historyFrom([], "").cursor === "c0", "옛 형식 since가 끝이면 빈 목록, 빈 기록 커서 c0");
  let lost = false;
  try { historyFrom(replay, "3"); } catch (e) { lost = e instanceof TerminalCursorLostError; }
  check(lost, "기록이 since보다 적으면 TerminalCursorLostError");
  {
    // 답 없이 끝난 마지막 턴 뒤에 터미널 첫 말이 오면 묶음 수는 그대로여도 새 커서로는 빠지지 않는다
    const before = [replay[1], replay[2]];
    const cur = historyFrom(before).cursor;
    const after = historyFrom([...before, upd({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "터미널 첫 말" } }), upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "터미널 답" } })], cur);
    check(after.events.length === 4 && (after.events[0] as { text: string }).text === "터미널 첫 말", "답 없는 턴 뒤의 터미널 첫 턴도 가져온다", after.events.length);
    // 중간에 비-대화 알림(usage_update)이 진입 때 있었다가 복귀 때 빠져도 새 터미널 턴이 유실되지 않는다
    const withUsage = [replay[1], upd({ sessionUpdate: "usage_update", used: 1 }), replay[2], upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "이전 답" } })];
    const curWithUsage = historyFrom(withUsage).cursor;
    const withoutUsageAfter = [
      replay[1],
      replay[2],
      upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "이전 답" } }),
      upd({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "새 말" } }),
      upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "새 답" } }),
    ];
    const got = historyFrom(withoutUsageAfter, curWithUsage);
    check(got.events.length === 4 && (got.events[0] as { text: string }).text === "새 말", "중간 비-대화 알림 개수가 달라져도 새 터미널 턴을 유실 없이 가져온다", got);
    // 옛 u<N> 커서 형식도 계속 읽는다
    check(historyFrom([...before, upd({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "옛 커서 뒤" } })], "u2").events.length === 3, "옛 u<N> 커서 하위 호환");
    let lost3 = false;
    try { historyFrom(before, "c9"); } catch (e) { lost3 = e instanceof TerminalCursorLostError; }
    check(lost3, "새 형식 커서가 기록보다 길면 TerminalCursorLostError");
  }
  const k = kindsOf(codec, h);
  check(k.liveOnly === 0 && k.types.join() === wantTypes.join(), `${label} 정규화 순서·라이브 전용 0건`, k);
}

// ── Grok launch ──
console.log("Grok launch");
{
  const launches = await Promise.all(MODES.map((m) => grokTerminal.launch(opts(m, { model: "m1", effort: "high" }))));
  const flat = launches.map((l) => l.args);
  check(flat.every((a) => has(a, "-r", "11111111-2222-4333-8444-555566667777") && has(a, "-m", "m1") && has(a, "--reasoning-effort", "high") && !a.includes("--fork-session") && a.includes("--no-alt-screen")), "-r·모델·effort·--no-alt-screen, fork 없음");
  check(
    has(flat[0], "--permission-mode", "default", "--sandbox", "workspace") && has(flat[1], "--permission-mode", "acceptEdits") && has(flat[2], "--permission-mode", "auto") && flat[3].includes("--always-approve") && !flat[3].includes("--permission-mode"),
    "모드 넷",
  );
  const env = launches[0].env;
  check(env.GROK_DISABLE_AUTOUPDATER === "1" && env.GROK_TELEMETRY_ENABLED === "0", "업데이트·관측 끄기 env");
}

// ── Antigravity launch ──
console.log("Antigravity launch");
{
  const launches = await Promise.all(MODES.map((m) => antigravityTerminal.launch(opts(m, { model: "m1", effort: "high" }))));
  const flat = launches.map((l) => l.args);
  check(flat.every((a) => has(a, "--conversation", "11111111-2222-4333-8444-555566667777") && has(a, "--model", "m1")), "--conversation·모델");
  check(flat.every((a) => !a.includes("high") && !a.some((x) => /effort/i.test(x))), "effort 인자 없음");
  check(
    flat.every((a) => has(a, "--settings") && a[a.indexOf("--settings") + 1]?.includes('"altScreenMode":"never"')),
    "모든 모드에서 대체 화면 끔(--settings)",
    flat,
  );
  check(
    flat[0][flat[0].indexOf("--settings") + 1]?.includes('"agentMode":""') &&
      has(flat[1], "--mode", "accept-edits") &&
      has(flat[2], "--mode", "auto") &&
      flat[3].includes("--dangerously-skip-permissions"),
    "모드 넷(manual은 agentMode 빈값으로 전역 자동 승인 상속 차단)",
    flat,
  );
  check(launches[0].env.AGY_CLI_DISABLE_AUTO_UPDATE === "1", "자동 업데이트 끔");
}

// ── Codex · Ollama ──
console.log("Codex launch");
{
  const setup = { configOverrides: [], env: {} };
  const flat = MODES.map((m) => codexLaunchArgs(opts(m, { model: "m1", effort: "high" }), setup));
  check(flat.every((a) => a.includes("--no-daemon") && a.includes("--no-alt-screen") && has(a, "-c", "check_for_update_on_startup=false") && has(a, "resume") && has(a, "-m", "m1") && a.includes("11111111-2222-4333-8444-555566667777")), "--no-daemon·--no-alt-screen·업데이트 확인 끔·이어가기 키·모델");
  check(flat.every((a) => has(a, "-c", 'model_reasoning_effort="high"')) && !codexLaunchArgs(opts("manual"), setup).some((a) => a.includes("model_reasoning_effort")), "effort는 -c 설정으로, 없으면 인자도 없다");
  check(
    has(flat[0], "-a", "on-request", "-s", "workspace-write") &&
      has(flat[0], "-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true") &&
      has(flat[0], "-c", "sandbox_workspace_write.exclude_slash_tmp=true") &&
      has(flat[1], "-a", "on-request", "-s", "workspace-write") &&
      has(flat[2], "-a", "on-request", "-s", "workspace-write") &&
      has(flat[2], "-c", 'approvals_reviewer="auto_review"') &&
      has(flat[0], "-c", 'approvals_reviewer="user"') &&
      has(flat[1], "-c", 'approvals_reviewer="user"') &&
      flat[2].filter((a) => a.includes("approvals_reviewer")).length === 1 &&
      flat[3].includes("--dangerously-bypass-approvals-and-sandbox") &&
      !flat[3].includes("-a"),
    "모드 넷(/tmp·TMPDIR 쓰기 제한 포함)",
  );
  check(flat.every((a) => !a.some((x) => x.includes("untrusted") || x.includes("daemon_auto_start"))), "untrusted·데몬 자동 시작 설정이 어느 모드에도 없다");
  const l = await createCodexTerminal(() => setup).launch(opts("manual"));
  check(l.args.includes("--no-daemon") && l.env.AETHER_AUTH_TOKEN === undefined, "launch 결과");
}
console.log("Ollama launch");
{
  const l = await ollamaServices.terminal.launch(opts("manual"));
  const home = l.env.CODEX_HOME ?? "";
  check(home === path.join(process.env.AETHER_DATA_DIR!, "ollama-codex-home"), "CODEX_HOME은 데이터 폴더의 전용 폴더", home);
  const cs = l.args.flatMap((a, i) => (l.args[i - 1] === "-c" ? [a] : []));
  check(cs.some((c) => c.startsWith("model_provider=")) && cs.some((c) => c.includes(".name=")) && cs.some((c) => c.includes("base_url")) && cs.some((c) => c.includes("wire_api")), "공급처 설정 -c 넷", cs);
}
console.log("Codex history");
{
  const turn = (id: string, items: unknown[], completedAt: number) => ({ id, items, itemsView: "full", status: "completed", error: null, startedAt: completedAt - 1, completedAt, durationMs: 1000 });
  const thread = {
    id: "th-1",
    turns: [
      turn("tn-1", [
        { type: "userMessage", id: "it-1", clientId: null, content: [{ type: "text", text: "deploy ", text_elements: [] }, { type: "text", text: "확인해줘", text_elements: [] }] },
        { type: "reasoning", id: "it-2", summary: ["요약"], content: ["읽자"] },
        { type: "agentMessage", id: "it-3", text: "확인했습니다", phase: null, memoryCitation: null },
      ], 3),
      turn("tn-2", [
        { type: "userMessage", id: "it-4", clientId: null, content: [{ type: "text", text: "고마워", text_elements: [] }] },
        { type: "agentMessage", id: "it-5", text: "천만에요", phase: null, memoryCitation: null },
      ], 5),
    ],
  } as never;
  const all = codexHistoryFrom(thread);
  check(all.cursor === "tn-2" && all.events.length === 9, "커서는 마지막 턴 id, since 없으면 전부", all.events.length);
  check((all.events[0] as { text: string }).text === "deploy 확인해줘", "글 부분만 이어 붙여 user_msg");
  const first = all.events[1] as { msg: { params: { turn: { items: unknown[]; status: string } } } };
  const done = all.events[4] as { msg: { method: string; params: { turn: { items: unknown[] } } } };
  check(first.msg.params.turn.status === "inProgress" && done.msg.method === "turn/completed" && done.msg.params.turn.items.length === 0, "턴 시작·끝 알림, 끝 알림의 항목 목록은 비운다");
  const k = kindsOf(codexCodec, all);
  const fixture = fs.readFileSync(path.join(import.meta.dirname, "fixtures/codex_events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as AetherEvent);
  const fx = fixture.filter((e) => e.kind === "codex" && ["turn/started", "item/completed", "turn/completed"].includes((e.msg as { method: string }).method));
  const fxTypes = fx.flatMap((e) => codexCodec.normalize(e).map((a) => a.type));
  check(k.liveOnly === 0 && k.types.filter((t) => t !== "user_text").slice(0, 3).join() === fxTypes.slice(0, 3).join() && k.types.slice(0, 2).join() === "user_text,turn_started", "정규화 종류 순서가 저장된 사건과 같고 라이브 전용 0건", { k: k.types, fx: fxTypes });
  check(codexHistoryFrom(thread, "tn-1").events.length === 4 && codexHistoryFrom(thread, "tn-2").events.length === 0, "since 이후 턴만");
  let lost = false;
  try { codexHistoryFrom(thread, "nope"); } catch (e) { lost = e instanceof TerminalCursorLostError; }
  let partial: unknown;
  try { codexHistoryFrom({ id: "t", turns: [turn("tn-1", [], 1), { ...turn("tn-9", [], 2), itemsView: "summary" }] } as never, "tn-1"); } catch (e) { partial = e; }
  check(partial instanceof Error && !(partial instanceof TerminalCursorLostError), "복귀 시 항목이 전부 실리지 않은 턴은 커서 손실이 아닌 일반 오류");
  const entryWithSummary = codexHistoryFrom({ id: "t", turns: [{ ...turn("tn-9", [], 1), itemsView: "summary" }] } as never);
  check(entryWithSummary.cursor === "tn-9" && entryWithSummary.events.length > 0, "진입 커서 확인에서는 과거 요약 턴이 있어도 막지 않는다");
  // 도구 항목(commandExecution·fileChange)은 item/started와 item/completed 쌍으로 방출돼 tool_call과 tool_result가 모두 살아난다
  const toolThread = {
    id: "th-tools",
    turns: [
      turn("tn-t1", [
        { type: "userMessage", id: "u-1", clientId: null, content: [{ type: "text", text: "고쳐줘", text_elements: [] }] },
        { type: "commandExecution", id: "cmd-1", command: "npm test", cwd: "/repo/alpha", processId: null, status: "completed", commandActions: [], aggregatedOutput: "ok", exitCode: 0, durationMs: 10 },
        { type: "fileChange", id: "fc-1", status: "completed", changes: [{ path: "/repo/alpha/a.ts", kind: { type: "update", move_path: null }, diff: "+x" }] },
        { type: "agentMessage", id: "a-1", text: "끝", phase: null, memoryCitation: null },
      ], 10),
    ],
  } as never;
  const toolHist = codexHistoryFrom(toolThread);
  const toolNorm = toolHist.events.map((body, i) => ({ seq: i + 1, ts: i + 1, ...body }) as AetherEvent).flatMap((e) => codexCodec.normalize(e));
  const toolCalls = toolNorm.filter((e) => e.type === "tool_call");
  const toolResults = toolNorm.filter((e) => e.type === "tool_result");
  check(
    toolCalls.length === 2 &&
      toolResults.length === 2 &&
      toolCalls.some((c) => c.type === "tool_call" && c.target === "npm test") &&
      toolCalls.some((c) => c.type === "tool_call" && c.paths?.includes("/repo/alpha/a.ts")),
    "Codex 도구 항목은 started·completed 쌍으로 정규화돼 명령과 수정 경로가 보존된다",
    { toolCalls, toolResults },
  );
  check(lost && codexHistoryFrom({ id: "t", turns: [] } as never).cursor === "", "없는 since는 TerminalCursorLostError, 빈 기록 커서는 빈 문자열");
}

console.log(`\n${fail === 0 ? "✅" : "❌"} terminal_adapters: ${pass} 통과, ${fail} 실패`);
process.exit(fail === 0 ? 0 : 1);
