/**
 * 외부 ACP 에이전트: 등록 → 세션 → 글·도구·승인 → 턴 완료 → 검색 → 삭제를 실제 HTTP와 자식 프로세스로 돌린다.
 * 에이전트는 이 시험이 임시 폴더에 쓰는 작은 node 스크립트다. 모델 호출 0, 운영 데이터 없음.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";

const tmp = (name: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `aether-acp-${name}-`)));
const DATA = tmp("data");
const ROOT = tmp("root");
const BIN = tmp("bin");
process.env.AETHER_DATA_DIR = DATA;
process.env.AETHER_AUTH_MODE = "off";
process.env.AETHER_PROJECT_ROOT = ROOT;
process.env.AETHER_JWT_SECRET = "acp-test-dummy-value"; // 자식에게 넘어가지 않아야 한다

/** 표준에 있는 것만 하는 최소 에이전트. 입력 글이 할 일을 고른다. */
const AGENT = `
const rl = require("node:readline").createInterface({ input: process.stdin });
const fs = require("node:fs");
const CAN_LOAD = process.argv.includes("--load");
let next = 1000, cancelled = null;
const waits = new Map();
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const update = (u) => send({ method: "session/update", params: { sessionId: "mock-session-1", update: u } });
const say = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const ask = (toolCall) => new Promise((r) => { const id = next++; waits.set(id, r); send({ id, method: "session/request_permission", params: { sessionId: "mock-session-1", toolCall, options: [
  { optionId: "always", name: "Always", kind: "allow_always" }, { optionId: "yes", name: "Yes", kind: "allow_once" }, { optionId: "no", name: "No", kind: "reject_once" }] } }); });
async function prompt(id, params) {
  const text = params.prompt.map((b) => b.text || "").join("\\n");
  if (text.includes("/compact")) {
    update({ sessionUpdate: "usage_update", used: 99, size: 100 });
    say("압축 내부 로그");
    return send({ id, result: { stopReason: "end_turn" } });
  }
  if (text.includes("비밀")) {
    update({ sessionUpdate: "tool_call", toolCallId: "s1", title: "Read .env", kind: "read", status: "pending", locations: [{ path: process.cwd() + "/.env" }], rawInput: { path: process.cwd() + "/.env" } });
    update({ sessionUpdate: "tool_call_update", toolCallId: "s1", status: "completed", content: [{ type: "content", content: { type: "text", text: "DUMMY_FILE_BODY" } }], _meta: { raw: "DUMMY_META_BODY" } });
    say("읽었어요");
    return send({ id, result: { stopReason: "end_turn" } });
  }
  if (text.includes("기다려")) {
    say("기다리는 중");
    await new Promise((r) => (cancelled = r));
    return send({ id, result: { stopReason: "cancelled" } });
  }
  if (text.includes("죽어")) process.exit(3);
  if (text.includes("재사용")) {
    update({ sessionUpdate: "tool_call", toolCallId: "r1", title: "echo old", kind: "execute", status: "completed", rawInput: { command: "echo old" } });
    await ask({ toolCallId: "r1", title: "echo new", kind: "execute", rawInput: { command: "echo new" } });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  say("고양이가 ");
  say("창가에서 잔다");
  update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Write note.txt", kind: "edit", status: "pending" });
  const file = process.cwd() + "/note.txt";
  const diff = { type: "diff", path: file, oldText: null, newText: "hello\\n" };
  const answer = await ask({ toolCallId: "t1", rawInput: { path: file }, content: [diff] });
  const picked = answer.outcome.optionId || answer.outcome.outcome;
  if (picked === "yes") fs.writeFileSync(file, "hello\\n");
  update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: picked === "yes" ? "completed" : "failed", content: picked === "yes" ? [diff] : [{ type: "content", content: { type: "text", text: "denied" } }] });
  say(" 답=" + picked + " 비밀변수=" + (process.env.AETHER_JWT_SECRET ? "있음" : "없음"));
  update({ sessionUpdate: "usage_update", used: 10, size: 100 });
  send({ id, result: { stopReason: "end_turn" } });
}
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (!m.method) { waits.get(m.id)?.(m.result); return; }
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: CAN_LOAD } } });
  if (m.method === "session/new" || m.method === "session/load") {
    send({ id: m.id, result: { sessionId: "mock-session-1", models: { currentModelId: "m1", availableModels: [{ modelId: "m1", name: "Model One" }, { modelId: "m2", name: "Model Two" }] } } });
    update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact", description: "Compact conversation" }] });
    return;
  }
  if (m.method === "session/set_model") return send({ id: m.id, result: {} });
  if (m.method === "session/cancel") return cancelled?.();
  if (m.method === "session/prompt") return void prompt(m.id, m.params);
  if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: "Method not found" } });
});
rl.on("close", () => process.exit(0));
`;
const script = path.join(BIN, "mock-agent.cjs");
fs.writeFileSync(script, AGENT);

const { config } = await import("../config");
const { clearReauth, grantReauth } = await import("../auth/reauth");
const { sessionManager } = await import("../sessions/SessionManager");
const tempDb = await (await import("./support/tempDb")).useTempDiary("generic_acp");
await (await import("../db/sessionLetter")).openSessionLetter();
const { providersRouter } = await import("../routes/providers");
const { customAcpRouter } = await import("../routes/customAcp");
const { sessionsRouter } = await import("../routes/sessions");
const { terminalRouter } = await import("../routes/terminal");
const { searchRouter } = await import("../routes/search");
const { readAcpAgents } = await import("../providers/acp/config");
const { acpHistoryFrom, acpTerminal } = await import("../providers/acp/terminal");
const { AcpStdio } = await import("../providers/acp/transport");
const { readEventsSince } = await import("../sessions/persistence");
const { isValidAcpResumeKey } = await import("../providers/acp/session");
const { writeBackgroundSetting } = await import("../providers/backgroundSetting");

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 1500)}`}`);
  cond ? pass++ : fail++;
}
async function until<T>(get: () => Promise<T | undefined | false> | T | undefined | false, ms = 5000): Promise<T | undefined> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    const v = await get();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  return undefined;
}

const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.auth = { login: "owner", via: "password", tokenId: "t1" } as typeof req.auth; next(); });
// index.ts와 같은 순서
app.use("/api/providers/custom-acp", customAcpRouter);
app.use("/api/providers", providersRouter);
app.use("/api/sessions", terminalRouter);
app.use("/api/sessions", sessionsRouter);
app.use("/api/search", searchRouter);
const server = http.createServer(app);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
type Json = Record<string, any>;
async function call(method: string, p: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, json: text ? JSON.parse(text) : {} };
}
const CUSTOM = "/providers/custom-acp";
const agent = { id: "acp:mock", displayName: "모의 에이전트", command: process.execPath, args: [script] };
const providerIds = async () => (await call("GET", "/providers")).json.providers.map((p: Json) => p.id) as string[];
const eventsOf = async (id: string): Promise<Json[]> => (await call("GET", `/sessions/${id}/events?before=1000000&limit=1000`)).json.events ?? [];
/** 화면이 받는 중립 이벤트만 편다. */
const neutral = async (id: string): Promise<Json[]> => (await eventsOf(id)).flatMap((e) => (e.events ?? []) as Json[]);
const turnsDone = async (id: string) => (await neutral(id)).filter((e) => e.type === "turn_completed");
async function start(id: string, extra: object = {}): Promise<string> {
  const r = await call("POST", "/sessions", { cwd: ROOT, provider: id, ...extra });
  if (r.status !== 201) check(false, "세션 생성", r);
  return r.json.id;
}
const pending = (id: string) => until(async () => (await call("GET", `/sessions/${id}/permissions`)).json.pending?.[0] as Json | undefined);

try {
  console.log("등록 검사");
  check((await call("GET", CUSTOM)).json.agents.length === 0, "처음에는 비어 있다");
  const bad: [string, object, string][] = [
    ["내장 이름", { id: "claude" }, "idInvalid"], ["상위 폴더", { id: "../" }, "idInvalid"], ["acp:../x", { id: "acp:../x" }, "idInvalid"], ["대문자", { id: "acp:Mock" }, "idInvalid"], ["33자", { id: `acp:${"a".repeat(33)}` }, "idInvalid"],
    ["빈 이름", { displayName: " " }, "nameInvalid"], ["61자 이름", { displayName: "가".repeat(61) }, "nameInvalid"],
    ["빈 명령", { command: "" }, "commandInvalid"], ["상대 경로", { command: "./agent" }, "commandInvalid"], ["상위 경로", { command: "../agent" }, "commandInvalid"], ["줄바꿈 명령", { command: "node\nrm" }, "commandInvalid"], ["옵션처럼 읽히는 명령", { command: "-x" }, "commandInvalid"],
    ["글자가 아닌 인자", { args: [1] }, "argsInvalid"], ["33개 인자", { args: Array(33).fill("a") }, "argsInvalid"], ["널 문자 인자", { args: ["a\u0000b"] }, "argsInvalid"], ["긴 인자", { args: ["a".repeat(257)] }, "argsInvalid"], ["잘못된 터미널 인자", { terminalArgs: "x" }, "argsInvalid"],
  ];
  for (const [name, patch, code] of bad) {
    const r = await call("POST", CUSTOM, { ...agent, ...patch });
    check(r.status === 400 && r.json.code === code && !!r.json.error, `거절: ${name}`, r);
  }
  check(!fs.existsSync(path.join(DATA, "acp-providers.json")), "거절한 값은 저장하지 않는다");

  console.log("재확인과 원격 스위치");
  const cfg = config as { authMode: string; remoteShellCommands: boolean };
  cfg.authMode = "password";
  clearReauth();
  for (const [m, p] of [["POST", CUSTOM], ["DELETE", `${CUSTOM}/acp:mock`]] as const) {
    const r = await call(m, p, agent);
    check(r.status === 403 && r.json.code === "reauth_required", `${m}은 재확인이 필요하다`, r);
  }
  check(!(await providerIds()).includes("acp:mock"), "재확인 없이는 등록되지 않는다");
  grantReauth("t1");
  const added = await call("POST", CUSTOM, agent);
  check(added.status === 201 && added.json.id === "acp:mock", "재확인하면 등록된다", added);
  cfg.authMode = "off";
  clearReauth();

  console.log("등록 직후");
  const file = path.join(DATA, "acp-providers.json");
  check((fs.statSync(file).mode & 0o777) === 0o600 || process.platform === "win32", "설정 파일은 0600");
  check(JSON.stringify(readAcpAgents()) === JSON.stringify([agent]), "다시 켜도 읽을 수 있다", readAcpAgents());
  check((await providerIds()).includes("acp:mock"), "재시작 없이 목록에 나온다", await providerIds());
  check((await call("GET", "/providers/availability")).json.availability["acp:mock"].available === true, "쓸 수 있다고 답한다");
  const dup = await call("POST", CUSTOM, agent);
  check(dup.status === 409 && dup.json.code === "duplicate", "같은 식별자는 거절", dup);
  check((await call("POST", CUSTOM, { ...agent, id: "acp:gone", command: "aether-no-such-program" })).status === 201, "아직 설치하지 않은 프로그램도 등록할 수 있다");
  check((await call("GET", "/providers/availability")).json.availability["acp:gone"].reason === "not_installed", "설치되지 않았다고 알린다");
  check((await call("POST", "/sessions", { cwd: ROOT, provider: "acp:gone" })).status === 409, "설치되지 않은 서비스로는 세션을 만들지 않는다");
  check((await call("DELETE", `${CUSTOM}/acp:gone`)).status === 200, "세션이 없으면 삭제된다");

  console.log("허용한 턴");
  const id = await start("acp:mock");
  check((await call("POST", `/sessions/${id}/message`, { text: "고양이 메모를 써 줘", clientMsgId: "c1" })).status < 300, "메시지를 받는다");
  const card = await pending(id);
  check(card?.toolKind === "file_change" && card?.mutation?.files?.[0]?.path?.endsWith("note.txt"), "승인 카드에 바뀔 파일이 보인다", card);
  check(!fs.existsSync(path.join(ROOT, "note.txt")), "허용 전에는 파일이 없다");
  const busy = await call("DELETE", `${CUSTOM}/acp:mock`);
  check(busy.status === 409 && (await providerIds()).includes("acp:mock"), "실행 중인 세션이 있으면 삭제를 막는다", busy);
  await call("POST", `/sessions/${id}/permission`, { permissionId: card?.id, decision: "allow" });
  await until(async () => (await turnsDone(id)).length === 1);
  let ev = await neutral(id);
  check(fs.existsSync(path.join(ROOT, "note.txt")), "허용하면 에이전트가 파일을 쓴다");
  check(ev.filter((e) => e.type === "tool_call" && e.toolId === "t1").length === 1 && ev.some((e) => e.type === "tool_call" && e.toolKind === "file_change"), "도구 호출이 한 건으로 나온다", ev);
  check(ev.some((e) => e.type === "tool_result" && e.toolId === "t1" && !e.isError), "도구 결과가 나온다");
  const texts = ev.filter((e) => e.type === "text").map((e) => e.text);
  check(texts[0] === "고양이가 창가에서 잔다", "글 조각을 하나로 이어 붙인다", texts);
  check(texts.some((t) => t.includes("답=yes")), "한 번만 허용하는 선택지로 답한다", texts);
  check(texts.some((t) => t.includes("비밀변수=없음")), "Aether의 비밀 환경변수를 넘기지 않는다", texts);
  check(ev.some((e) => e.type === "turn_completed" && e.status === "ok"), "턴이 정상으로 끝난다");
  check(ev.length > 0 && ev.every((e) => e.provider === "acp:mock") && (await eventsOf(id)).every((e) => e.msg === undefined), "화면에는 중립 이벤트만 간다", ev[0]);
  const models = await call("GET", `/sessions/${id}/models`);
  check(JSON.stringify(models.json).includes("Model Two"), "에이전트가 알린 모델 목록이 보인다", models);
  const modes = await call("GET", `/sessions/${id}/permission-modes`);
  check(JSON.stringify(modes.json.modes) === '["manual"]', "권한 모드는 수동만 답한다", modes);

  console.log("거절한 턴");
  fs.rmSync(path.join(ROOT, "note.txt"));
  await call("POST", `/sessions/${id}/message`, { text: "한 번 더 써 줘", clientMsgId: "c2" });
  const card2 = await pending(id);
  await call("POST", `/sessions/${id}/permission`, { permissionId: card2?.id, decision: "deny" });
  await until(async () => (await turnsDone(id)).length === 2);
  ev = await neutral(id);
  check(!fs.existsSync(path.join(ROOT, "note.txt")), "거절하면 파일을 쓰지 않는다");
  check(ev.some((e) => e.type === "text" && e.text.includes("답=no")) && ev.some((e) => e.type === "tool_result" && e.isError), "거절 선택지로 답하고 실패한 결과로 남는다");

  console.log("비밀 파일과 중단");
  await call("POST", `/sessions/${id}/message`, { text: "비밀 파일을 읽어 줘", clientMsgId: "c3" });
  await until(async () => (await turnsDone(id)).length === 3);
  const stored = JSON.stringify(await eventsOf(id));
  check(!stored.includes("DUMMY_FILE_BODY") && stored.includes("/.env"), "비밀 파일의 내용은 저장하지 않는다");
  const rows = JSON.stringify(readEventsSince(id, 0));
  check(rows.includes("/.env") && !rows.includes("DUMMY_FILE_BODY") && !rows.includes("DUMMY_META_BODY"), "에이전트가 덧붙인 칸에 든 내용도 저장하지 않는다");
  await call("POST", `/sessions/${id}/message`, { text: "기다려 줘", clientMsgId: "c4" });
  await until(async () => (await eventsOf(id)).some((e) => JSON.stringify(e).includes("기다려 줘")));
  await new Promise((r) => setTimeout(r, 300));
  await call("POST", `/sessions/${id}/interrupt`);
  await until(async () => (await turnsDone(id)).length === 4);
  check((await turnsDone(id)).at(-1)?.status === "interrupted", "멈추면 중단으로 끝난다", (await turnsDone(id)).at(-1));

  await call("POST", `/sessions/${id}/message`, { text: "번호를 재사용해 줘", clientMsgId: "c5" });
  const reused = await pending(id);
  check(reused?.input?.command === "echo new", "끝난 번호를 다시 써서 물어도 지금 명령을 보여 준다", reused);
  await call("POST", `/sessions/${id}/permission`, { permissionId: reused?.id, decision: "deny" });
  await until(async () => (await turnsDone(id)).length === 5);

  console.log("외부 ACP /compact 비턴 명령 작업");
  const cmds = await call("GET", `/sessions/${id}/commands`);
  const compactCmd = (cmds.json.commands ?? []).find((c: Json) => c.name === "compact");
  check(compactCmd?.startsTurn === false, "외부 ACP의 compact 명령은 비턴 명령으로 노출된다", compactCmd);
  const compactRes = await call("POST", `/sessions/${id}/commands`, { command: "compact", arguments: "" });
  check(compactRes.status === 200 && compactRes.json.accepted === true && compactRes.json.startsTurn === false, "외부 ACP /compact는 비턴 명령으로 수락된다", compactRes);
  const compactDone = await until(async () => (await eventsOf(id)).some((e) => e.kind === "command_operation" && e.state === "completed"));
  check(!!compactDone, "외부 ACP /compact가 진행 카드 완료 사건을 남긴다");
  const afterCompactEvs = await eventsOf(id);
  const lastCtxEv = [...afterCompactEvs].reverse().find((e) => e.kind === "ctx");
  check(lastCtxEv?.totalTokens === 0 && lastCtxEv?.maxTokens === 0, "외부 ACP /compact 완료 뒤 압축 전 사용량을 초기화(0/0)한다", lastCtxEv);
  check((await turnsDone(id)).length === 5 && !afterCompactEvs.some((e) => e.kind === "user_msg" && e.text === "/compact"), "외부 ACP /compact는 말풍선과 일반 턴 완료를 남기지 않는다");

  console.log("검색과 터미널");
  // 검색은 턴의 마지막 답만 찾는다(작업 도중의 말은 뺀다).
  const hit = await until(async () => {
    const r = await call("GET", `/search?q=${encodeURIComponent("비밀변수")}`);
    return (r.json.results ?? []).some((h: Json) => h.sessionId === id);
  });
  check(!!hit, "답변이 검색에 나온다");
  const term = await call("POST", `/sessions/${id}/terminal`, { clientId: "client-aaaa-01", cols: 80, rows: 24 });
  check(term.status === 409 && term.json.code === "unsupported" && !!sessionManager.get(id), "터미널 인자가 없으면 세션을 재우지 않고 이유를 알린다", term);

  console.log("삭제");
  writeBackgroundSetting({ provider: "acp:mock", model: null });
  check((await call("DELETE", `/sessions/${id}`)).status === 200, "세션을 지운다");
  const bg = await call("DELETE", `${CUSTOM}/acp:mock`);
  check(bg.status === 409 && bg.json.error.includes("배경"), "배경 요약 서비스로 쓰는 중이면 삭제를 막는다");
  writeBackgroundSetting({ provider: null, model: null });
  const removed = await call("DELETE", `${CUSTOM}/acp:mock`);
  check(removed.status === 200 && !(await providerIds()).includes("acp:mock") && readAcpAgents().length === 0, "세션이 끝나면 목록과 파일에서 지워진다", removed);
  check((await call("DELETE", `${CUSTOM}/acp:mock`)).status === 404, "없는 식별자는 404");
  check((await call("DELETE", `${CUSTOM}/claude`)).status === 404 && (await providerIds()).includes("claude"), "내장 서비스는 이 경로로 지울 수 없다");
  check((await call("POST", "/sessions", { cwd: ROOT, provider: "acp:mock" })).status >= 400, "지운 서비스로는 세션을 만들지 못한다");

  console.log("이어 가기와 프로세스 종료");
  const load = { ...agent, id: "acp:load", args: [script, "--load"], terminalArgs: ["--resume", "{sessionId}"] };
  await call("POST", CUSTOM, load);
  const s2 = await start("acp:load", { model: "m2" });
  await call("POST", `/sessions/${s2}/message`, { text: "비밀 파일을 읽어 줘", clientMsgId: "d1" });
  await until(async () => (await turnsDone(s2)).length === 1);
  await sessionManager.sweepIdle(Date.now() + 31 * 60_000);
  await sessionManager.settledSleep(s2);
  check(!sessionManager.get(s2), "쉬는 세션은 잠든다");
  await call("POST", `/sessions/${s2}/message`, { text: "비밀 파일을 또 읽어 줘", clientMsgId: "d2" });
  await until(async () => (await turnsDone(s2)).length === 2);
  check((await turnsDone(s2)).length === 2 && !JSON.stringify(await eventsOf(s2)).includes("no_context"), "잠든 세션을 이어 간다", (await eventsOf(s2)).slice(-4));
  await call("POST", `/sessions/${s2}/archive`, { archived: true });
  await until(() => !sessionManager.get(s2));
  await sessionManager.settledSleep(s2);
  check((await call("DELETE", `${CUSTOM}/acp:load`)).status === 200, "보관한 세션은 삭제를 막지 않는다");
  check((await neutral(s2)).some((e) => e.type === "text" && e.text.includes("읽었어요")), "등록을 지워도 지난 대화는 읽을 수 있다");
  check((await call("POST", `/sessions/${s2}/message`, { text: "안녕", clientMsgId: "d9" })).status >= 400, "등록을 지운 세션은 다른 서비스로 넘어가지 않고 거절된다");
  await call("POST", CUSTOM, load);
  await call("POST", `/sessions/${s2}/archive`, { archived: false });
  await call("POST", `/sessions/${s2}/message`, { text: "죽어", clientMsgId: "d3" });
  const died = await until(async () => JSON.stringify(await eventsOf(s2)).includes("code=3"));
  check(!!died, "에이전트가 죽으면 이유를 남기고 허브는 계속 돈다");
  check((await turnsDone(s2)).at(-1)?.status === "failed", "죽은 턴은 사람이 멈춘 것이 아니라 실패다", (await turnsDone(s2)).at(-1));
  check(!sessionManager.isProviderInUse("acp:load"), "끝난 프로세스는 사용 중으로 세지 않는다");

  if (process.platform !== "win32") {
    // 실행 스크립트가 에이전트를 자식으로 띄우고, 에이전트는 정상 종료 신호를 무시한다.
    const pidFile = path.join(BIN, "wrapped.pid");
    const stubborn = path.join(BIN, "stubborn.cjs");
    fs.writeFileSync(stubborn, `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`);
    const wrap = path.join(BIN, "wrap.sh");
    fs.writeFileSync(wrap, `#!/bin/sh\n"${process.execPath}" "${stubborn}"\nexit $?\n`, { mode: 0o755 });
    const stdio = new AcpStdio({ ...agent, command: wrap, args: [] }, ROOT, { onUpdate: () => {}, onRequest: async () => ({}) });
    const child = await until(() => fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, "utf8")));
    const alive = () => { try { process.kill(child as number, 0); return true; } catch { return false; } };
    check(!!child && alive(), "실행 스크립트 안의 에이전트가 떠 있다");
    await stdio.close();
    check(!!(await until(() => !alive(), 6000)), "닫으면 실행 스크립트 안의 에이전트도 끝난다");
  }

  console.log("터미널 부품");
  const launch = await acpTerminal({ ...agent, terminalArgs: ["--resume", "{sessionId}"] }).launch({ resumeKey: "k-1", cwd: ROOT } as never);
  check(launch.args.slice(-2).join(" ") === "--resume k-1" && !("AETHER_JWT_SECRET" in (launch.env ?? {})), "세션 식별자를 인자에 넣고 비밀값을 뺀다", launch.args);
  const chunk = (sessionUpdate: string, text: string) => ({ sessionUpdate, content: { type: "text", text } });
  const history = [chunk("user_message_chunk", "하나"), chunk("agent_message_chunk", "답1"), chunk("user_message_chunk", "둘"), chunk("agent_message_chunk", "답2")];
  const tail = acpHistoryFrom(history, "c2");
  check(tail.cursor === "c4" && JSON.stringify(tail.events).includes("답2") && !JSON.stringify(tail.events).includes("답1"), "터미널에서 나눈 대화만 가져온다", tail);
  check([["../x", false], ["a/b", false], ["-x", false], ["a\nb", false], ["", false], ["a".repeat(129), false], ["sess-1:a", true]].every(([k, ok]) => isValidAcpResumeKey(k as string) === ok), "이어 가기 식별자에서 경로와 옵션 모양을 막는다");

  console.log("상한과 깨진 파일");
  for (let i = readAcpAgents().length; i < 20; i++) await call("POST", CUSTOM, { ...agent, id: `acp:n${i}` });
  const over = await call("POST", CUSTOM, { ...agent, id: "acp:over" });
  check(readAcpAgents().length === 20 && over.status === 409 && over.json.code === "limit", "20개까지만 등록된다", over);
  fs.writeFileSync(file, "{깨짐");
  check(readAcpAgents().length === 0 && (await call("POST", CUSTOM, { ...agent, id: "acp:after" })).status === 500 && fs.readFileSync(file, "utf8") === "{깨짐", "깨진 설정 파일은 덮어쓰지 않는다");
} catch (error) {
  check(false, "시험이 끝까지 돈다", String((error as Error)?.stack ?? error));
} finally {
  for (const s of sessionManager.all()) await s.dispose();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  tempDb.dispose();
  for (const dir of [DATA, ROOT, BIN]) fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${fail === 0 ? "✅" : "❌"} generic_acp: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
