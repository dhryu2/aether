/**
 * AntigravityRuntime 계약 검증 — 가짜 agy(stdio), 모델 호출 0.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AutoResumeTrack } from "../sessions/autoResume";

process.env.AETHER_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "aether-agyrt-"));
process.env.AETHER_ANTIGRAVITY_SHUTDOWN_GRACE_MS = "500";
const CALLS_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "aether-agyrt-calls-")), "calls.jsonl");
process.env.FAKE_AGY_CALLS_FILE = CALLS_FILE;
const SETMODE_FAIL_FILE = path.join(path.dirname(CALLS_FILE), "setmode-fail");
process.env.FAKE_AGY_SETMODE_FAIL_FILE = SETMODE_FAIL_FILE;
const delayFile = path.join(path.dirname(CALLS_FILE), "setmode-delay");
process.env.FAKE_AGY_SETMODE_DELAY_FILE = delayFile;

const { makeFakeAntigravityBin, FAKE_AGY_SESSION_ID } = await import("./support/fakeAntigravityStdio");
const fake = makeFakeAntigravityBin();
process.env.AETHER_ANTIGRAVITY_BIN = fake.bin;

const { AntigravityRuntime, pickOptionId, parseElicitationForm, elicitationReply } = await import("../sessions/runtimes/antigravity");
const { antigravityCodec } = await import("../sessions/codec/antigravity");
const { trackAutoResume } = await import("../sessions/autoResume");
type RuntimeT = InstanceType<typeof AntigravityRuntime>;
type RuntimeStartOptions = import("../providers/types").RuntimeStartOptions;
type RawProviderEventBody = import("../types").RawProviderEventBody;

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 400)}`}`);
  cond ? pass++ : fail++;
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 8000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (cond()) return true;
    await sleep(10);
  }
  return cond();
}

type Call = { method: string; params: Record<string, unknown> };
/** 가짜가 지금까지 받은 호출(모든 프로세스 합산, 파일 기록). */
function allCalls(): Call[] {
  try {
    return fs.readFileSync(CALLS_FILE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call);
  } catch {
    return [];
  }
}
const resetCalls = () => fs.writeFileSync(CALLS_FILE, "");

type Harness = {
  rt: RuntimeT;
  events: RawProviderEventBody[];
  streamError: Error | null;
  resumeKeys: string[];
  asks: import("../providers/types").PermissionAsk[];
  questions: import("../providers/types").QuestionAsk[];
  perm: "allow" | "deny";
  answer: import("../providers/types").QuestionOutcome;
  methods(): string[];
};
const open = new Set<RuntimeT>();
let seq = 0;

function start(over: Partial<RuntimeStartOptions> = {}): Harness {
  const h = {
    events: [] as RawProviderEventBody[],
    resumeKeys: [] as string[],
    asks: [] as Harness["asks"],
    questions: [] as Harness["questions"],
    perm: "allow" as const,
    answer: { answered: true, answers: [{ chosen: ["Blue"] }, { chosen: ["Cat", "Dog"], custom: "Bird" }] } as Harness["answer"],
    streamError: null as Error | null,
  } as Harness;
  h.rt = new AntigravityRuntime({
    sessionId: `sess-${++seq}`,
    cwd: process.env.AETHER_DATA_DIR!,
    permissionMode: "manual",
    onPermission: async (ask) => {
      h.asks.push(ask);
      return h.perm === "allow" ? { allow: true } : { allow: false, message: "거부" };
    },
    onQuestion: async (ask) => {
      h.questions.push(ask);
      return h.answer;
    },
    onResumeKey: (k) => h.resumeKeys.push(k),
    ...over,
  });
  open.add(h.rt);
  void (async () => {
    try {
      for await (const ev of h.rt.events()) h.events.push(ev);
    } catch (e) {
      h.streamError = e as Error;
    }
  })();
  h.methods = () => h.events.map((e) => (e.msg as { method?: string })?.method ?? "");
  return h;
}
const turnsDone = (h: Harness) => h.methods().filter((m) => m === "session/prompt_result").length;
const spawnArgvs = () => allCalls().filter((c) => c.method === "__spawn").map((c) => c.params.argv as string[]);
const permissionAnswers = () => allCalls().filter((c) => c.method === "permissionAnswer").map((c) => JSON.stringify(c.params));

async function main() {
  // ① 새 세션
  {
    resetCalls();
    const h = start({ systemAppend: "항상 존댓말로 답한다" });
    const hs = await h.rt.handshake();
    check(hs.models.length === 3 && hs.models.map((m) => m.value).join() === "gemini-4-hydrogen-high,gemini-4-hydrogen-xhigh,gemini-4-hydrogen-low", "① agy가 준 모델이 거르지 않고 그대로 나온다", hs.models);
    check(hs.models.find((m) => m.isDefault)?.value === "gemini-4-hydrogen-high" && hs.models.every((m) => !m.supportsEffort), "① 기본 모델은 currentModelId, 강도 선택은 없다");
    check((await h.rt.handshake()) === hs, "① 여러 번 불러도 같은 결과 객체");
    check(h.resumeKeys[0] === FAKE_AGY_SESSION_ID, "① 이어가기 식별자를 가장 이른 시점에 알린다", h.resumeKeys);
    const calls = allCalls();
    const init = calls.find((c) => c.method === "initialize")!;
    const caps = init.params.clientCapabilities as { elicitation?: unknown; terminal?: boolean; fs?: Record<string, boolean> };
    check(!!caps.elicitation && caps.terminal === false && caps.fs?.readTextFile === false && caps.fs?.writeTextFile === false, "① initialize가 질문 폼을 받겠다고 알리고 fs·terminal은 끈다", caps);
    const created = calls.find((c) => c.method === "session/new")!;
    const meta = created.params._meta as { antigravity?: { systemPrompt?: { append?: string } } };
    check(meta?.antigravity?.systemPrompt?.append === "항상 존댓말로 답한다", "① 시스템 지침은 _meta.antigravity.systemPrompt.append로 넣는다", created.params);
    check(Array.isArray(created.params.mcpServers) && typeof created.params.cwd === "string", "① session/new에 cwd와 mcpServers가 있다");
    check(spawnArgvs()[0]?.join(" ") === "acp", "① spawn 인자는 acp뿐이다(full이 아니면 권한 우회 인자 없음)", spawnArgvs());
    check(calls.some((c) => c.method === "session/set_mode" && c.params.modeId === "default"), "① 수동 모드는 set_mode default로 맞춘다", calls.map((c) => c.method));
    check(!calls.some((c) => c.method === "session/set_model"), "① 모델을 안 정했으면 set_model을 안 보낸다");
    const spawn = calls.find((c) => c.method === "__spawn")!;
    check(spawn.params.envHasMcpToken === false && spawn.params.envValuesContainBearer === false, "① 지식 토큰이 자식 환경에 없다", spawn.params);
    check(h.rt.capabilities.planReview === false, "① 계획 검토 능력은 없다");
    await h.rt.dispose();
  }

  // ①b 모드별 set_mode, 새 세션 기본은 자동
  for (const [mode, id] of [["edits", "accept-edits"], ["auto", "auto"], [undefined, "auto"]] as const) {
    resetCalls();
    const h = start({ permissionMode: mode });
    await h.rt.handshake();
    check(allCalls().some((c) => c.method === "session/set_mode" && c.params.modeId === id), `①b ${mode ?? "미지정"}: set_mode ${id}`);
    const modes = await h.rt.permissionModes();
    check(modes.modes.join() === "manual,edits,auto,full" && modes.current === (mode ?? "auto"), `①b ${mode ?? "미지정"}: 모드 목록과 현재 모드`, modes);
    await h.rt.dispose();
  }

  // ② 턴
  {
    resetCalls();
    const h = start();
    h.rt.push({ text: "@@thought@@ 안녕" });
    check(await until(() => turnsDone(h) === 1), "② 턴이 끝까지 흐른다");
    const methods = h.methods();
    check(methods.includes("session/prompt_started") && methods.indexOf("session/prompt_started") < methods.indexOf("session/prompt_result") && methods.at(-1) === "session/prompt_result", "② 턴 시작 사건 뒤 마지막에 턴 종료 사건이 온다", methods);
    const updates = h.events.map((e) => (e.msg as { params?: { update?: { sessionUpdate?: string } } }).params?.update?.sessionUpdate);
    check(!updates.includes("session_info_update"), "② 제목 갱신은 화면 사건으로 내지 않는다", updates);
    check(updates.includes("agent_message") && updates.includes("agent_thought"), "② 청크는 턴 끝에 모아 한 번 영속한다", updates);
    const norm = h.events.flatMap((e) => antigravityCodec.normalize(e as never));
    check(norm.some((a) => a.type === "text" && a.text.includes("안녕")), "② 본문이 정규화된다");
    check(norm.some((a) => a.type === "usage_update" && a.totalTokens === 1200 && a.maxTokens === 1048576), "② 문맥 점유량이 정규화된다");
    const usage = await h.rt.contextUsage();
    check(usage.totalTokens === 1200 && usage.maxTokens === 1048576, "② 문맥 점유량을 기억한다", usage);
    const u = await h.rt.usage();
    check(u.windowsAvailable && u.windows[0]?.utilization === 25 && u.context?.used === 1200, "② usage()는 구독 한도 창과 문맥 점유량을 함께 싣는다", u);
    const chunks = h.events.filter((e) => /_chunk$/.test(String((e.msg as { params?: { update?: { sessionUpdate?: string } } }).params?.update?.sessionUpdate)));
    check(chunks.length > 0 && chunks.every((e) => antigravityCodec.isLiveOnly(e as never)) && h.events.filter((e) => antigravityCodec.isLiveOnly(e as never)).length === chunks.length, "② 청크만 라이브 전용이고 나머지는 영속 대상이다");
    await h.rt.dispose();
  }

  // ③ 큐: 진행 중에는 다음 prompt를 보내지 않는다
  {
    resetCalls();
    const h = start();
    h.rt.push({ text: "@@slow@@ 첫 번째" });
    await until(() => h.methods().includes("session/prompt_started"));
    h.rt.push({ text: "두 번째" });
    await sleep(80);
    check(allCalls().filter((c) => c.method === "session/prompt").length === 1, "③ 진행 중에는 다음 prompt를 보내지 않는다");
    check(await until(() => turnsDone(h) === 2, 10000), "③ 앞 턴이 끝나면 다음 턴이 이어진다");
    await h.rt.dispose();
  }

  // ④ 취소
  {
    resetCalls();
    const h = start();
    h.rt.push({ text: "@@slow@@ 세어라" });
    await until(() => h.methods().includes("session/prompt_started"));
    await h.rt.interrupt();
    check(await until(() => turnsDone(h) === 1), "④ 중단 후 턴이 끝난다");
    check(allCalls().some((c) => c.method === "session/cancel"), "④ session/cancel 알림을 보낸다");
    const last = h.events.filter((e) => (e.msg as { method?: string }).method === "session/prompt_result").pop();
    check((last?.msg as { params?: { stopReason?: string } })?.params?.stopReason === "cancelled", "④ stopReason이 cancelled다");
    await h.rt.dispose();
  }

  // ⑤ 권한: 허용·거부
  for (const perm of ["allow", "deny"] as const) {
    resetCalls();
    const h = start();
    h.perm = perm;
    h.rt.push({ text: "@@perm@@ 실행" });
    check(await until(() => turnsDone(h) === 1), `⑤ ${perm}: 턴이 끝난다`);
    check(h.asks.length === 1 && h.asks[0].toolKind === "bash" && h.asks[0].input.command === "ls", "⑤ 명령 승인 카드가 bash로 오고 명령이 실린다", h.asks[0]);
    check(h.asks[0].displayName !== "ls" && h.asks[0].description === "list" && !("CommandLine" in h.asks[0].input), "⑤ 명령 승인 카드는 짧은 제목·요약(toolSummary)을 쓰고 CommandLine 중복을 없앤다", h.asks[0]);
    check(permissionAnswers()[0]?.includes(`"optionId":"${perm}"`) === true, `⑤ ${perm}: ${perm} 옵션을 고른다`, permissionAnswers());
    const results = h.events.flatMap((e) => antigravityCodec.normalize(e as never)).filter((a) => a.type === "tool_result");
    check(results.length === 1 && (results[0].type === "tool_result" && (results[0].isError === true) === (perm === "deny")), `⑤ ${perm}: 결과 사건은 끝난 때 한 번만 나온다`, results);
    await h.rt.dispose();
  }

  // ⑤b 비밀 경로 카드
  {
    resetCalls();
    const h = start();
    h.rt.push({ text: "@@permsecret@@ 써라" });
    check(await until(() => turnsDone(h) === 1), "⑤b 턴이 끝난다");
    const ask = h.asks[0];
    check(ask?.toolKind === "file_change" && JSON.stringify(ask.input).includes("example-outside/.env"), "⑤b 파일 변경 카드와 경로", ask);
    check(!JSON.stringify(ask ?? {}).includes("DUMMY-SECRET"), "⑤b 비밀 내용은 카드 입력과 미리보기에 없다", ask);
    await h.rt.dispose();
  }

  // ⑤c 경로가 배열 안에만 있어도 비밀 경로 카드가 값을 가린다
  {
    resetCalls();
    const h = start();
    h.rt.push({ text: "@@permsecret2@@ 써라" });
    check(await until(() => turnsDone(h) === 1), "⑤c 턴이 끝난다");
    check(h.asks.length === 1 && !JSON.stringify(h.asks[0]).includes("DUMMY-SECRET"), "⑤c 배열 안 비밀 경로와 경로 칸의 객체 값이 카드에 남지 않는다", h.asks[0]);
    await h.rt.dispose();
  }

  // ⑥ 지식 도구는 카드 없이 허용, 이름만 닮은 도구는 카드
  {
    resetCalls();
    const h = start();
    h.rt.push({ text: "@@know@@ 불러" });
    check(await until(() => turnsDone(h) === 1), "⑥ 턴이 끝난다");
    check(h.asks.length === 0 && permissionAnswers()[0]?.includes('"optionId":"allow"') === true, "⑥ 지식 도구는 카드 없이 allow한다", { asks: h.asks.length, answers: permissionAnswers() });
    h.rt.push({ text: "@@knowfake@@ 불러" });
    check(await until(() => turnsDone(h) === 2), "⑥ 두 번째 턴이 끝난다");
    check(h.asks.length === 1, "⑥ 이름만 닮은 명령 실행은 카드가 뜬다", h.asks.length);
    h.rt.push({ text: "@@knowghost@@ 불러" });
    check(await until(() => turnsDone(h) === 3), "⑥ 세 번째 턴이 끝난다");
    check(h.asks.length === 2 && h.asks[1].toolName === "other", "⑥ mcp_aether_ 모양이어도 이 세션에 붙지 않은 도구는 카드가 뜬다", h.asks.map((a) => a.toolName));
    await h.rt.dispose();
  }

  // ⑦ 모델·강도
  {
    resetCalls();
    const h = start({ model: "gemini-4-hydrogen-low" });
    await h.rt.handshake();
    check(allCalls().some((c) => c.method === "session/set_model" && c.params.modelId === "gemini-4-hydrogen-low"), "⑦ 시작 모델이 기본과 다르면 세션을 연 뒤 set_model로 맞춘다");
    await h.rt.setModel("gemini-4-hydrogen-xhigh");
    check(allCalls().filter((c) => c.method === "session/set_model").at(-1)?.params.modelId === "gemini-4-hydrogen-xhigh", "⑦ setModel은 프로세스를 다시 띄우지 않고 set_model을 보낸다");
    check(spawnArgvs().length === 1, "⑦ 모델을 바꿔도 프로세스는 하나다", spawnArgvs());
    await h.rt.setModel("Gemini 4 Hydrogen (High)");
    check(allCalls().filter((c) => c.method === "session/set_model").at(-1)?.params.modelId === "gemini-4-hydrogen-high", "⑦ 표시 이름으로도 고른다");
    const err = await h.rt.setModel("nope").then(() => null, (e: Error) => e);
    check(!!err && /nope/.test(err.message), "⑦ 모르는 모델은 거부한다", err?.message);
    const eff = await h.rt.setEffort("high").then(() => null, (e: Error) => e);
    check(!!eff, "⑦ 강도 변경은 조용히 성공하지 않고 거부한다", eff?.message);
    await h.rt.dispose();
  }

  // ⑧ 이어가기
  {
    resetCalls();
    const h = start({ resumeKey: FAKE_AGY_SESSION_ID, model: "gemini-4-hydrogen-low", permissionMode: "edits" });
    await h.rt.handshake();
    const calls = allCalls();
    const resumed = calls.find((c) => c.method === "session/resume");
    check(resumed?.params.sessionId === FAKE_AGY_SESSION_ID && !calls.some((c) => c.method === "session/new"), "⑧ 재개는 session/resume이다", calls.map((c) => c.method));
    check(calls.some((c) => c.method === "session/set_model" && c.params.modelId === "gemini-4-hydrogen-low") && calls.some((c) => c.method === "session/set_mode" && c.params.modeId === "accept-edits"), "⑧ 이어간 뒤 모델과 모드를 다시 설정한다");
    await h.rt.dispose();
    const bad = start({ resumeKey: "00000000-0000-4000-8000-000000000000" });
    const e = await bad.rt.handshake().then(() => null, (x: Error) => x);
    check(!!e && /Failed to read session/.test(e.message), "⑧ 없는 세션은 준비가 거부된다", e?.message);
    await bad.rt.dispose();
  }

  // ⑨ 권한 모드 변경
  {
    resetCalls();
    const h = start();
    await h.rt.handshake();
    check((await h.rt.setPermissionMode("edits")).deferred === false && allCalls().some((c) => c.method === "session/set_mode" && c.params.modeId === "accept-edits"), "⑨ 진행 중이 아니면 set_mode로 즉시 바꾼다");
    check((await h.rt.permissionModes()).current === "edits", "⑨ 현재 모드가 바뀐다");
    fs.writeFileSync(SETMODE_FAIL_FILE, "");
    const e = await h.rt.setPermissionMode("auto").then(() => null, (x: Error) => x);
    fs.rmSync(SETMODE_FAIL_FILE, { force: true });
    check(!!e && (await h.rt.permissionModes()).current === "edits", "⑨ set_mode가 실패하면 성공한 척하지 않고 값을 되돌린다", e?.message);
    // 진행 중에 바꾸면 다음 턴 앞에서 맞춘다
    h.rt.push({ text: "@@slow@@ 천천히" });
    await until(() => h.methods().includes("session/prompt_started"));
    resetCalls();
    check((await h.rt.setPermissionMode("auto")).deferred === true, "⑨ 진행 중이면 deferred다");
    check(!allCalls().some((c) => c.method === "session/set_mode"), "⑨ 진행 중에는 set_mode를 보내지 않는다");
    await h.rt.interrupt();
    await until(() => turnsDone(h) === 1);
    h.rt.push({ text: "다음 턴" });
    await until(() => turnsDone(h) === 2);
    const order = allCalls().map((c) => c.method).filter((m) => m === "session/set_mode" || m === "session/prompt");
    check(order[0] === "session/set_mode" && order.includes("session/prompt"), "⑨ 다음 턴 앞에서 모드를 맞춘다", order);
    await h.rt.dispose();
  }

  // ⑨b full 재기동
  {
    resetCalls();
    const h = start();
    await h.rt.handshake();
    check((await h.rt.setPermissionMode("full")).deferred === false, "⑨b full로 가면 프로세스를 다시 띄운다");
    const argvs = spawnArgvs();
    check(argvs.length === 2 && argvs[1].includes("--dangerously-skip-permissions"), "⑨b 새 프로세스에만 권한 우회 인자가 있다", argvs);
    check(allCalls().some((c) => c.method === "session/resume" && c.params.sessionId === FAKE_AGY_SESSION_ID), "⑨b 같은 세션을 이어 연다");
    const policy = await h.rt.effectivePermissionPolicy();
    check(policy.bypassAll === true, "⑨b 정책이 전면 우회를 보고한다", policy);
    h.rt.push({ text: "full에서 한 턴" });
    check(await until(() => turnsDone(h) === 1), "⑨b 다시 띄운 뒤에도 턴이 돈다");
    resetCalls();
    await h.rt.setPermissionMode("manual");
    check(spawnArgvs().length === 1 && !spawnArgvs()[0].includes("--dangerously-skip-permissions") && allCalls().some((c) => c.method === "session/set_mode" && c.params.modeId === "default"), "⑨b full에서 나오면 인자 없이 다시 띄우고 모드를 맞춘다", spawnArgvs());
    check(h.streamError === null, "⑨b 재기동은 세션 스트림을 끝내지 않는다", h.streamError?.message);
    await h.rt.dispose();
  }

  // ⑩ 질문 폼
  {
    resetCalls();
    const h = start();
    h.rt.push({ text: "@@ask@@ 물어봐" });
    check(await until(() => turnsDone(h) === 1), "⑩ 질문 뒤 턴이 끝난다");
    const ask = h.questions[0];
    check(ask?.questions.length === 2 && ask.questions[0].question === "Choose Red or Blue:" && ask.questions[0].options.map((o) => o.label).join() === "Red,Blue" && ask.questions[1].multiSelect === true, "⑩ 폼이 공통 질문 두 개로 온다", ask?.questions);
    check(ask?.lead === "받음:", "⑩ 앞 설명(lead)을 카드에 싣는다", ask?.lead);
    const ans = allCalls().find((c) => c.method === "elicitationAnswer")?.params as { action?: string; content?: Record<string, unknown> };
    check(ans?.action === "accept" && JSON.stringify(ans.content) === JSON.stringify({ q1: "2", q2: ["1", "2"], q2_other: "Bird" }), "⑩ 고른 이름을 const로 되돌리고 직접 쓴 답은 _other에만 넣는다", ans);
    check(!!ans?.content && !("q1_other" in ans.content), "⑩ 직접 쓴 답이 없으면 q1_other를 넣지 않는다");
    h.answer = { answered: false, reason: "skip" };
    h.rt.push({ text: "@@ask@@ 또 물어봐" });
    check(await until(() => turnsDone(h) === 2), "⑩ 건너뛴 뒤 턴이 끝난다");
    check((allCalls().filter((c) => c.method === "elicitationAnswer").at(-1)?.params as { action?: string })?.action === "decline", "⑩ 건너뛰면 decline이다");
    const before = h.questions.length;
    h.rt.push({ text: "@@ask-url@@ 폼 아님" });
    check(await until(() => turnsDone(h) === 3), "⑩ form이 아닌 mode 뒤 턴이 끝난다");
    check(h.questions.length === before && (allCalls().filter((c) => c.method === "elicitationAnswer").at(-1)?.params as { action?: string })?.action === "decline", "⑩ form이 아닌 mode는 카드 없이 decline이다");
    await h.rt.dispose();
  }
  check(parseElicitationForm({ mode: "form", requestedSchema: { properties: { a: { type: "number" } } } }) === null, "⑩ 모르는 모양의 폼은 null(건너뛴다)");
  check(pickOptionId([{ optionId: "a", kind: "allow_always" }, { optionId: "b", kind: "allow_once" }], "allow") === "b" && pickOptionId([{ optionId: "x", kind: "allow_once" }], "deny") === undefined, "⑩ 옵션은 한 번 허용을 먼저 고르고 없는 계열은 undefined");
  check(pickOptionId([{ optionId: "a", kind: "allow_always" }, { optionId: "c", kind: "allow" }], "allow") === "c", "⑩-2 한 번 허용이 없으면 항상·세션 범위가 아닌 옵션을 먼저 고른다");
  check(pickOptionId([{ optionId: "a", kind: "allow_always" }, { optionId: "s", kind: "allow_session" }], "allow") === "a", "⑩-3 넓은 범위뿐이면 그것을 고른다(카드가 범위를 알린다)");
  check(JSON.stringify(elicitationReply([], { answered: false, reason: "x" })) === '{"action":"decline"}', "⑩ 답이 없으면 decline");

  // ⑪ 명령·압축
  {
    resetCalls();
    const ops: import("../providers/types").RuntimeCommandOperation[] = [];
    const ctxUpdates: import("../providers/types").ContextUsage[] = [];
    const h = start({
      onCommandOperation: (o) => ops.push(o),
      onContextUsage: (u) => ctxUpdates.push(u),
    });
    await h.rt.handshake();
    await until(() => h.methods().includes("session/update"));
    const cmds = await h.rt.listCommands();
    check(cmds.map((c) => c.name).join() === "compact,plan", "⑪ agy가 알린 명령이 메뉴에 오른다", cmds.map((c) => c.name));
    check(cmds.find((c) => c.name === "compact")?.startsTurn === false && cmds.find((c) => c.name === "plan")?.startsTurn === true, "⑪ compact는 비턴 명령이고 plan은 턴 명령이다", cmds);

    // 먼저 일반 턴을 한 번 돌아 사용량(1200/1048576)을 채운다.
    h.rt.push({ text: "일반 대화" });
    check(await until(() => turnsDone(h) === 1), "⑪ 일반 턴이 끝난다");
    const beforeUsage = await h.rt.contextUsage();
    check(beforeUsage.totalTokens === 1200 && beforeUsage.maxTokens === 1048576, "⑪ 압축 전 사용량이 1200이다", beforeUsage);

    const eventsBeforeCompact = h.events.length;
    const r = await h.rt.executeCommand({ name: "compact", arguments: "" });
    check(r.accepted && r.startsTurn === false, "⑪ /compact는 비턴 명령 작업으로 받아들여진다", r);
    check(ops.length === 1 && ops[0].state === "started" && ops[0].blocksInput, "⑪ 압축 시작 진행 카드를 낸다", ops);
    check(await until(() => ops.length === 2), "⑪ 압축 완료 진행 카드로 닫힌다");
    check(ops[1].state === "completed" && ops[1].operationId === ops[0].operationId, "⑪ 같은 작업이 완료로 닫힌다", ops);
    check(JSON.stringify(allCalls().filter((c) => c.method === "session/prompt").at(-1)?.params).includes('"/compact"'), "⑪ /compact를 프롬프트로 보낸다");
    check(turnsDone(h) === 1 && h.events.length === eventsBeforeCompact, "⑪ 압축 중 텍스트·usage_update·prompt_result를 대화 스트림에 섞지 않는다", h.events.slice(eventsBeforeCompact));
    check(ctxUpdates.length === 1 && ctxUpdates[0].totalTokens === 0 && ctxUpdates[0].maxTokens === 0, "⑪ 압축 완료 시 압축 전 캐시를 비우고 재측정 대기(0/0)를 알린다", ctxUpdates);
    const afterUsage = await h.rt.contextUsage();
    check(afterUsage.totalTokens === 0 && afterUsage.maxTokens === 0, "⑪ 압축 직후 contextUsage()도 압축 전 값을 돌려주지 않는다", afterUsage);

    // 다음 일반 턴에서 새 사용량이 정상 복구된다.
    h.rt.push({ text: "압축 뒤 대화" });
    check(await until(() => turnsDone(h) === 2), "⑪ 압축 뒤 일반 턴이 끝난다");
    check((await h.rt.contextUsage()).totalTokens === 1200, "⑪ 다음 일반 턴의 새 사용량이 복구된다");

    check(!(await h.rt.executeCommand({ name: "nope", arguments: "" })).accepted, "⑪ 모르는 명령은 거부한다");
    await h.rt.compactContext();
    check(await until(() => ops.length === 4), "⑪ compactContext도 진행 카드 작업으로 완료된다", ops);
    check(ops[3].state === "completed" && turnsDone(h) === 2, "⑪ compactContext도 대화 턴을 만들지 않는다", ops);
    await h.rt.dispose();
  }

  // ⑪b session/resume 직후 available_commands_update가 아직 없어도 내장 /compact가 동작하고, 취소 시 실패로 닫힌다
  {
    resetCalls();
    const ops: import("../providers/types").RuntimeCommandOperation[] = [];
    const ctxUpdates: import("../providers/types").ContextUsage[] = [];
    const h = start({
      resumeKey: FAKE_AGY_SESSION_ID,
      onCommandOperation: (o) => ops.push(o),
      onContextUsage: (u) => ctxUpdates.push(u),
    });
    await h.rt.handshake();
    const cmds = await h.rt.listCommands();
    check(cmds.some((c) => c.name === "compact" && c.startsTurn === false), "⑪b resume 직후 동적 알림 없이도 내장 /compact가 목록에 있다", cmds);
    const r = await h.rt.executeCommand({ name: "compact", arguments: "@@slow@@" });
    check(r.accepted && r.startsTurn === false, "⑪b resume 직후 바로 /compact를 실행할 수 있다", r);
    await sleep(60);
    await h.rt.interrupt();
    check(await until(() => ops.length === 2), "⑪b 압축 중 취소하면 작업이 닫힌다", ops);
    check(ops[1].state === "failed" && ctxUpdates.length === 0, "⑪b 취소된 압축은 실패로 닫고 사용량을 초기화하지 않는다", { ops, ctxUpdates });
    await h.rt.dispose();
  }

  // ⑫ 종료 정리와 비정상 종료
  {
    resetCalls();
    const h = start();
    await h.rt.handshake();
    const pid = allCalls().find((c) => c.method === "__spawn")!.params.pid as number;
    await h.rt.dispose();
    await h.rt.dispose();
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    check(await until(() => !alive(), 3000), "⑫ dispose가 자식을 남기지 않는다(멱등)");
    check(h.streamError === null, "⑫ 정상 종료는 스트림 오류가 아니다");
    const c = start();
    await c.rt.handshake();
    const cpid = allCalls().filter((x) => x.method === "__spawn").at(-1)!.params.pid as number;
    process.kill(cpid, "SIGKILL");
    check(await until(() => c.streamError !== null), "⑫ 자식이 갑자기 죽으면 스트림이 오류로 끝난다", c.streamError?.message);
    await c.rt.dispose();
  }

  // ⑬ 실패한 턴
  {
    const h = start();
    h.rt.push({ text: "@@fail@@ 터져라" });
    check(await until(() => turnsDone(h) === 1), "⑬ 실패한 턴도 끝난다");
    const done = h.events.filter((e) => (e.msg as { method?: string }).method === "session/prompt_result").pop();
    check((done?.msg as { params?: { stopReason?: string; error?: string } }).params?.stopReason === "failed" && /exploded/.test(String((done?.msg as { params?: { error?: string } }).params?.error)), "⑬ 실패 사유가 실린다");
    check(antigravityCodec.normalize(done as never).some((a) => a.type === "turn_completed" && a.status === "failed"), "⑬ 정규화가 failed로 낸다");
    await h.rt.dispose();
  }

  // ⑬b 한도 초과로 실패한 턴은 계정 한도 조회로 풀리는 시각을 싣는다(조회 실패·시간 초과여도 턴은 끝난다)
  {
    const resultOf = (h: Harness) => (h.events.filter((e) => (e.msg as { method?: string }).method === "session/prompt_result").pop()?.msg as { params?: Record<string, unknown> }).params ?? {};
    const FUTURE = Date.parse("2099-01-01T00:00:00Z");
    process.env.FAKE_AGY_USAGE = "full";
    for (const [mark, status] of [["@@limit@@", undefined], ["@@limit429@@", 429]] as const) {
      const h = start();
      h.rt.push({ text: `${mark} 한도` });
      check(await until(() => turnsDone(h) === 1), `⑬b ${mark} 턴이 끝난다`);
      const p = resultOf(h);
      check(p.stopReason === "failed" && p.resetsAt === FUTURE && p.errorStatus === status, `⑬b ${mark} 풀리는 시각${status ? "과 상태코드" : ""}이 prompt_result에 실린다`, p);
      check(antigravityCodec.normalize(h.events.filter((e) => (e.msg as { method?: string }).method === "session/prompt_result").pop() as never).some((a) => a.type === "provider_notice" && a.kind === "rate_limit" && a.severity === "blocked" && a.resetsAt === FUTURE), `⑬b ${mark} 정규화가 시각 있는 막힘 알림을 낸다`);
      await h.rt.dispose();
    }
    process.env.FAKE_AGY_USAGE = "fail";
    {
      const h = start();
      h.rt.push({ text: "@@limit@@ 조회 실패" });
      check(await until(() => turnsDone(h) === 1), "⑬b 조회가 실패해도 턴은 끝난다");
      check(resultOf(h).resetsAt === undefined && resultOf(h).stopReason === "failed", "⑬b 조회가 실패하면 시각 없이 끝난다", resultOf(h));
      await h.rt.dispose();
    }
    {
      const h = start();
      h.rt.push({ text: "@@fail@@ 일반 실패" });
      await until(() => turnsDone(h) === 1);
      check(resultOf(h).resetsAt === undefined && resultOf(h).errorStatus === undefined, "⑬b 한도가 아닌 실패는 조회하지 않고 시각도 없다", resultOf(h));
      await h.rt.dispose();
    }
    // 실제 agy는 한도에 막혀도 안내를 답변 글로 보내고 end_turn으로 끝낸다. 그래도 재개 예약 판정까지 이어져야 한다
    for (const [mark, usage] of [["@@limittext@@", "fail"], ["@@limittext-notime@@", "full"]] as const) {
      process.env.FAKE_AGY_USAGE = usage;
      const h = start();
      const before = Date.now();
      h.rt.push({ text: mark });
      check(await until(() => turnsDone(h) === 1), `⑬c ${mark} 턴이 끝난다`);
      const p = resultOf(h);
      const at = Number(p.resetsAt);
      const span = (2 * 3600 + 46 * 60 + 59) * 1000;
      check(p.stopReason === "failed" && (usage === "full" ? at === FUTURE : at >= before + span && at <= Date.now() + span), `⑬c ${mark} 한도 실패로 바뀌고 풀리는 시각이 실린다`, p);
      const track: AutoResumeTrack = { turnOpen: true };
      const verdicts = h.events.map((e) => trackAutoResume(track, e as never, antigravityCodec.normalize(e as never))).filter(Boolean);
      check(verdicts.length === 1 && verdicts[0]?.type === "blocked" && verdicts[0].until === at, `⑬c ${mark} 재개 예약 판정이 난다`, verdicts);
      await h.rt.dispose();
    }
    delete process.env.FAKE_AGY_USAGE;
  }

  // ⑭ set_mode가 실패한 뒤에는 다음 턴이 같은 값이라도 다시 맞춘다
  {
    resetCalls();
    const h = start();
    await h.rt.handshake();
    fs.writeFileSync(SETMODE_FAIL_FILE, "");
    const e = await h.rt.setPermissionMode("edits").then(() => null, (x: Error) => x);
    fs.rmSync(SETMODE_FAIL_FILE, { force: true });
    check(!!e && (await h.rt.permissionModes()).current === "manual", "⑭ 실패한 변경은 값을 되돌린다", e?.message);
    resetCalls();
    h.rt.push({ text: "다음 턴" });
    check(await until(() => turnsDone(h) === 1), "⑭ 실패 뒤 턴이 돈다");
    const order = allCalls().map((c) => `${c.method}${c.params.modeId ?? ""}`).filter((m) => /^session\/(set_mode|prompt)/.test(m));
    check(order[0] === "session/set_modedefault" && order[1] === "session/prompt", "⑭ agy가 어느 모드인지 모르므로 되돌린 값(default)도 다시 맞춘 뒤 프롬프트를 보낸다", order);
    await h.rt.dispose();
  }

  // ⑮ 시작 모델: 표시 이름도 찾고, 목록에 없으면 다른 모델로 바꾸지 않고 거부한다
  {
    resetCalls();
    const byName = start({ model: "Gemini 4 Hydrogen (Low)" });
    await byName.rt.handshake();
    check(allCalls().some((c) => c.method === "session/set_model" && c.params.modelId === "gemini-4-hydrogen-low"), "⑮ 시작 모델은 표시 이름으로도 찾는다");
    await byName.rt.dispose();
    resetCalls();
    const unknown = start({ model: "gemini-9-gone" });
    const err = await unknown.rt.handshake().then(() => null, (x: Error) => x);
    check(!!err && /gemini-9-gone/.test(err.message) && !allCalls().some((c) => c.method === "session/set_model" || c.method === "session/prompt"), "⑮ 명시한 모델이 목록에 없으면 기본 모델로 조용히 바꾸지 않고 던진다", err?.message);
    await unknown.rt.dispose();
    const dflt = start();
    check((await dflt.rt.handshake()).models.some((m) => m.isDefault), "⑮ 모델을 안 정했으면 agy 기본으로 간다");
    await dflt.rt.dispose();
  }

  // ⑯ 재기동 중의 dispose와 입력 — 옛 자식을 닫는 순간(전환 중)에 끼어든다
  {
    const hookClose = (rt: RuntimeT, during: () => void) => {
      const stdio = (rt as unknown as { stdio: { close: () => Promise<unknown> } }).stdio;
      const orig = stdio.close.bind(stdio);
      stdio.close = () => {
        during();
        return orig();
      };
    };
    resetCalls();
    const h = start();
    await h.rt.handshake();
    hookClose(h.rt, () => void h.rt.dispose());
    const e = await h.rt.setPermissionMode("full").then(() => null, (x: Error) => x);
    await sleep(1500);
    check(!!e && spawnArgvs().length === 1, "⑯ 재기동 중에 dispose되면 새 자식을 띄우지 않는다", spawnArgvs());
    resetCalls();
    const g = start();
    await g.rt.handshake();
    hookClose(g.rt, () => g.rt.push({ text: "전환 중에 들어온 입력" }));
    await g.rt.setPermissionMode("full");
    check(await until(() => turnsDone(g) === 1), "⑯ 재기동 중에 들어온 입력은 전환이 끝난 뒤 처리된다");
    const done = g.events.filter((e) => (e.msg as { method?: string }).method === "session/prompt_result").pop();
    const seq = allCalls().map((c) => c.method).filter((m) => m === "session/resume" || m === "session/prompt");
    check((done?.msg as { params?: { stopReason?: string } }).params?.stopReason === "end_turn" && seq[0] === "session/resume" && seq.at(-1) === "session/prompt", "⑯ 새 자식이 준비된 뒤에 프롬프트가 간다", seq);
    const again = await g.rt.setPermissionMode("manual");
    check(again.deferred === false, "⑯ 전환이 끝난 뒤에는 다시 바꿀 수 있다");
    await g.rt.dispose();
  }

  // ⑰ 모드를 맞추는 사이에 중단하면 프롬프트를 보내지 않는다
  {
    resetCalls();
    const h = start();
    await h.rt.handshake();
    h.rt.push({ text: "@@slow@@ 첫 턴" });
    await until(() => h.methods().includes("session/prompt_started"));
    await h.rt.setPermissionMode("auto"); // 진행 중이라 다음 턴 앞으로 미룬다
    await h.rt.interrupt();
    await until(() => turnsDone(h) === 1);
    fs.writeFileSync(delayFile, "");
    resetCalls();
    h.rt.push({ text: "둘째 턴" });
    await until(() => allCalls().some((c) => c.method === "session/set_mode"));
    await h.rt.interrupt();
    check(await until(() => turnsDone(h) === 2), "⑰ 모드를 맞추던 턴도 끝난다");
    await sleep(600); // 지연된 set_mode 응답이 온 뒤에도 프롬프트가 안 가는지 본다
    fs.rmSync(delayFile, { force: true });
    const last = h.events.filter((e) => (e.msg as { method?: string }).method === "session/prompt_result").pop();
    check((last?.msg as { params?: { stopReason?: string } }).params?.stopReason === "cancelled" && !allCalls().some((c) => c.method === "session/prompt"), "⑰ 취소로 끝나고 둘째 프롬프트는 agy에 가지 않는다", allCalls().map((c) => c.method));
    await h.rt.dispose();
  }

  for (const rt of open) await rt.dispose();
  fs.rmSync(fake.dir, { recursive: true, force: true });
  console.log(`\nantigravity_runtime: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
