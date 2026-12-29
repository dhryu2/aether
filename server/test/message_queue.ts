/**
 * 대기 메시지 — 가짜 provider, 모델 호출 0.
 * 화면 없이 차례로 한 번씩 전송·수정·취소·저장과 복원·멈춤과 한도 막힘에서 보류·지금 보내기·실시간 알림.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { QueuedMessage, QueueState } from "../../shared/http";
import type { RuntimeStartOptions } from "../providers/types";
import type { LiveSession as Live } from "../sessions/LiveSession";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-queue-data-")));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-queue-root-")));
process.env.AETHER_DATA_DIR = DATA;
process.env.AETHER_PROJECT_ROOT = ROOT;
const { makeFakeCodexBin } = await import("./support/fakeAppServer");
process.env.AETHER_CODEX_BIN = makeFakeCodexBin().bin;

const { attachNotify } = await import("../notify/coordinator");
const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("message_queue"); // 임시 SQLite 일기
const store = await import("../sessions/persistence");
const queue = await import("../sessions/messageQueue");
const mock = await import("./support/mockProvider");
const { __registerProviderForTest } = await import("../providers/registry");
const { ClaudeRuntime } = await import("../sessions/runtimes/claude");
const { CodexRuntime } = await import("../sessions/runtimes/codex");
const { claudeCodec } = await import("../sessions/codec/claude");
const { codexCodec } = await import("../sessions/codec/codex");
const express = (await import("express")).default;
const { sessionsRouter } = await import("../routes/sessions");
const { streamRouter } = await import("../routes/stream");

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  cond ? pass++ : fail++;
}
const eq = (name: string, got: unknown, want: unknown) => check(JSON.stringify(got) === JSON.stringify(want), name, { got, want });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(fn: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!fn() && Date.now() < end) await sleep(5);
  return fn();
}

const unregister = __registerProviderForTest(mock.mockEntry);
sessionManager.setOnLive((session) => attachNotify(session, () => {}));
const app = express();
app.use(express.json());
app.use("/api/sessions", streamRouter);
app.use("/api/sessions", sessionsRouter);
const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/sessions`;

type Reply = { status: number; body: { qid?: string; queue?: QueueState; item?: QueuedMessage; error?: string; code?: string } };
async function call(method: string, url: string, body?: unknown): Promise<Reply> {
  const r = await fetch(`${base}/${url}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: (await r.json()) as Reply["body"] };
}
const add = (id: string, text: string, extra: object = {}) => call("POST", `${id}/queue`, { text, ...extra });
const texts = (id: string) => queue.queuedItems(id).map((it) => it.text);
const said = (id: string) => (store.readRecentEvents(id).filter((e) => e.kind === "user_msg") as unknown as { text: string }[]).map((e) => e.text);
const fileOf = (id: string) => path.join(DATA, id, "queue.json");

function mk() {
  const live = sessionManager.create({ cwd: ROOT, provider: mock.MOCK_PROVIDER });
  return { live, id: live.id, rt: mock.lastMockRuntime! };
}
/** 턴을 하나 열어 둔다. 끝내는 것은 시험이 emitRaw로 한다. */
async function mkRunning() {
  const s = mk();
  mock.mockState.manualReply = true;
  await s.live.push("첫 일");
  return s;
}

console.log("\n=== 화면이 없어도 턴이 끝날 때마다 하나씩 차례로 보낸다 ===");
{
  const { live, id, rt } = await mkRunning();
  try {
    const before = mock.mockState.pushCalls;
    const a = await add(id, "둘째", { clientMessageId: "c-2" });
    eq("받으면 201과 식별자", [a.status, a.body.qid], [201, "c-2"]);
    eq("같은 요청이 또 와도 하나다", (await add(id, "둘째", { clientMessageId: "c-2" })).body.queue?.items.length, 1);
    await add(id, "셋째");
    eq("도는 동안에는 보내지 않는다", [mock.mockState.pushCalls - before, texts(id)], [0, ["둘째", "셋째"]]);
    rt.emitRaw({ t: "done" });
    check(await waitUntil(() => texts(id).length === 1), "첫 턴이 끝나면 맨 앞이 나간다", texts(id));
    await sleep(50);
    eq("한 턴에 하나만", [mock.mockState.pushCalls - before, said(id), texts(id)], [1, ["첫 일", "둘째"], ["셋째"]]);
    rt.emitRaw({ t: "done" });
    check(await waitUntil(() => texts(id).length === 0), "다음 턴이 끝나면 다음이 나간다");
    rt.emitRaw({ t: "done" });
    await waitUntil(() => !live.isTurnOpen);
    await sleep(50);
    eq("순서대로 정확히 한 번씩", [mock.mockState.pushCalls - before, said(id)], [2, ["첫 일", "둘째", "셋째"]]);
    eq("다 보내면 파일도 없다", fs.existsSync(fileOf(id)), false);
    await add(id, "쉬는 중에 온 말");
    check(await waitUntil(() => said(id).at(-1) === "쉬는 중에 온 말"), "넣는 사이 턴이 이미 끝났으면 바로 보낸다");
  } finally {
    mock.mockState.manualReply = false;
    sessionManager.delete(id);
  }
}
{
  const { live, id } = await mkRunning();
  try {
    await add(id, "하나");
    await add(id, "둘");
    await add(id, "셋");
    mock.mockState.manualReply = false; // 이제부터 가짜 AI가 바로 답하고 턴을 닫는다
    mock.lastMockRuntime!.emitRaw({ t: "done" });
    check(await waitUntil(() => said(id).length === 4 && !live.isTurnOpen), "턴이 아주 빨리 끝나도 멈추지 않는다", said(id));
    eq("순서와 횟수가 맞는다", [said(id), texts(id)], [["첫 일", "하나", "둘", "셋"], []]);
  } finally {
    mock.mockState.manualReply = false;
    sessionManager.delete(id);
  }
}

console.log("\n=== 수정과 취소, 형식 검사 ===");
{
  const { id, rt } = await mkRunning();
  try {
    const a = (await add(id, "가", { texts: [{ name: "메모.txt", data: "원문" }] })).body.qid!;
    const b = (await add(id, "나")).body.qid!;
    const patched = await call("PATCH", `${id}/queue/${a}`, { text: "가 고침" });
    eq("고친 글이 제자리에 있다", [patched.status, texts(id)], [200, ["가 고침", "나"]]);
    eq("안 보낸 칸은 그대로다", queue.queuedItems(id)[0].texts, [{ name: "메모.txt", data: "원문" }]);
    eq("목록에는 글자 파일 이름만 있다", [patched.body.queue?.items[0].textNames, "texts" in patched.body.queue!.items[0]], [["메모.txt"], false]);
    const gone = await call("DELETE", `${id}/queue/${b}`);
    eq("취소하면 뺀 메시지를 돌려준다", [gone.status, gone.body.item?.text, texts(id)], [200, "나", ["가 고침"]]);
    eq("없는 것은 404", [(await call("PATCH", `${id}/queue/${b}`, { text: "x" })).status, (await call("DELETE", `${id}/queue/${b}`)).status], [404, 404]);
    eq("빈 글은 400", [(await add(id, "  ")).status, (await call("PATCH", `${id}/queue/${a}`, { text: "", texts: [] })).status], [400, 400]);
    eq("글이 아닌 값은 400", (await call("POST", `${id}/queue`, { text: 3 })).status, 400);
    eq("없는 세션은 404", (await add("no-such-session", "x")).status, 404);
    for (let i = texts(id).length; i < queue.MAX_QUEUED; i++) await add(id, `채움 ${i}`);
    eq("상한을 넘으면 409", [(await add(id, "넘침")).status, texts(id).length], [409, queue.MAX_QUEUED]);
    for (const it of queue.queuedItems(id).slice(1)) queue.removeQueued(id, it.qid);
    rt.emitRaw({ t: "done" });
    check(await waitUntil(() => said(id).length === 2), "고친 글이 나간다");
    eq("취소한 글은 나가지 않는다", said(id), ["첫 일", "가 고침"]);
  } finally {
    mock.mockState.manualReply = false;
    sessionManager.delete(id);
  }
}

console.log("\n=== 저장과 복원 ===");
{
  const { live, id, rt } = await mkRunning();
  try {
    await add(id, "재시작 뒤에도 남을 말", { clientMessageId: "keep-1" });
    await add(id, "그다음 말");
    eq("파일은 주인만 읽는다", fs.statSync(fileOf(id)).mode & 0o777, 0o600);
    eq("임시 파일이 남지 않는다", fs.readdirSync(path.join(DATA, id)).filter((f) => f.startsWith("queue.json.")), []);
    queue.forgetQueue(id); // 서버를 다시 켠 것처럼 메모리만 비운다
    const back = (await call("GET", `${id}/queue`)).body as unknown as QueueState;
    eq("디스크에서 되살아난다", back.items.map((it) => [it.qid, it.text])[0], ["keep-1", "재시작 뒤에도 남을 말"]);
    eq("되살린 목록은 붙들어 둔다", [back.held, back.items.length], [true, 2]);
    const before = mock.mockState.pushCalls;
    sessionManager.drainQueue(id);
    await sleep(30);
    eq("저절로 보내지 않는다", mock.mockState.pushCalls - before, 0);
    // 보낸 뒤 목록에서 빼기 전에 꺼진 경우: 파일에는 남았지만 대화에는 이미 있다.
    rt.emitRaw({ t: "done" });
    await waitUntil(() => said(id).includes("재시작 뒤에도 남을 말"));
    const sentOnce = mock.mockState.pushCalls;
    fs.writeFileSync(fileOf(id), JSON.stringify({ items: [{ qid: "keep-1", clientMessageId: "keep-1", text: "재시작 뒤에도 남을 말", createdAt: 1 }] }));
    queue.forgetQueue(id);
    rt.emitRaw({ t: "done" });
    check(await waitUntil(() => !live.isTurnOpen && texts(id).length === 0), "남아 있던 항목은 정리된다", texts(id));
    eq("이미 보낸 말은 두 번 보내지 않는다", [mock.mockState.pushCalls - sentOnce, said(id).filter((t) => t === "재시작 뒤에도 남을 말").length], [0, 1]);
    // 그 뒤로 대화가 길어져도 이미 보낸 말을 알아본다.
    (live as unknown as { buffer: unknown[] }).buffer.length = 0;
    for (let i = 0; i < 5; i++) rt.emitRaw({ t: "say", text: "가".repeat(20_000) });
    await waitUntil(() => !store.readRecentEvents(id).some((e) => e.kind === "user_msg"));
    (live as unknown as { buffer: unknown[] }).buffer.length = 0;
    eq("오래전에 보낸 말도 중복으로 걸러진다", await live.push("재시작 뒤에도 남을 말", undefined, undefined, "keep-1"), "duplicate");
    await add(id, "지울 세션의 말");
  } finally {
    mock.mockState.manualReply = false;
    sessionManager.delete(id);
  }
  eq("세션을 지우면 목록도 사라진다", [queue.queuedItems(id).length, fs.existsSync(fileOf(id))], [0, false]);
}

console.log("\n=== 멈춤·실패·한도 막힘에서는 보내지 않고 붙들어 둔다 ===");
for (const [name, end] of [
  ["멈춤", async (s: Awaited<ReturnType<typeof mkRunning>>) => s.live.interrupt()],
  ["실패", async (s) => s.rt.emitRaw({ t: "done", failed: true })],
  ["한도 막힘", async (s) => (s.rt.emitRaw({ t: "limit" }), s.rt.emitRaw({ t: "done", failed: true }))],
] as [string, (s: Awaited<ReturnType<typeof mkRunning>>) => Promise<unknown>][]) {
  const s = await mkRunning();
  try {
    await add(s.id, "다음 말");
    const before = mock.mockState.pushCalls;
    await end(s);
    check(await waitUntil(() => !s.live.isTurnOpen && queue.isQueueHeld(s.id)), `${name}: 붙들렸다는 표시가 켜진다`);
    await sleep(50);
    eq(`${name}: 보내지 않고 남아 있다`, [mock.mockState.pushCalls - before, texts(s.id)], [0, ["다음 말"]]);
    const sent = await call("POST", `${s.id}/queue/flush`);
    eq(`${name}: 사람이 지금 보내기를 누르면 나간다`, [sent.status, said(s.id).at(-1), texts(s.id)], [200, "다음 말", []]);
    eq(`${name}: 일하는 중에 다시 누르면 409`, [(await add(s.id, "또 다음")).status, (await call("POST", `${s.id}/queue/flush`)).status], [201, 409]);
    s.rt.emitRaw({ t: "done" });
    check(await waitUntil(() => said(s.id).at(-1) === "또 다음"), `${name}: 정상으로 끝나면 다시 저절로 나간다`);
  } finally {
    mock.mockState.manualReply = false;
    sessionManager.delete(s.id);
  }
}

for (const copyOnly of [false, true]) {
  const s = await mkRunning();
  let next: string | undefined;
  try {
    await add(s.id, "멈춘 뒤 붙들린 말");
    await s.live.interrupt();
    await waitUntil(() => !s.live.isTurnOpen && queue.isQueueHeld(s.id));
    await sessionManager.startHandoff(s.id, { copyOnly: copyOnly || undefined });
    s.rt.emitRaw({ t: "say", text: "<aether-handoff>\n본문\n</aether-handoff>" });
    s.rt.emitRaw({ t: "done" });
    await waitUntil(() => (copyOnly ? s.live.handoffJob?.state === "copy_ready" : !!s.live.handoffTo));
    next = s.live.handoffTo;
    await sleep(50);
    eq(`넘기기(${copyOnly ? "복사만" : "새 세션"}) 뒤에도 멈춘 말을 저절로 보내지 않는다`, [texts(s.id), queue.isQueueHeld(s.id), said(s.id).includes("멈춘 뒤 붙들린 말")], [["멈춘 뒤 붙들린 말"], true, false]);
  } finally {
    mock.mockState.manualReply = false;
    sessionManager.delete(s.id);
    if (next) sessionManager.delete(next);
  }
}
{
  const s = await mkRunning();
  try {
    await add(s.id, "실행기가 죽은 뒤 남은 말");
    await s.rt.dispose();
    await waitUntil(() => s.live.isEnded);
    await sleep(20);
    eq("실행기가 끝나면 붙들렸다고 알린다", [texts(s.id).length, queue.isQueueHeld(s.id)], [1, true]);
  } finally {
    mock.mockState.manualReply = false;
    sessionManager.delete(s.id);
  }
}

console.log("\n=== 승인 대기와 빈 목록 ===");
{
  const { live, id } = mk();
  try {
    eq("비었을 때 지금 보내기는 409", (await call("POST", `${id}/queue/flush`)).body.code, "empty");
    live.push("ASK:foo");
    await waitUntil(() => live.pendingPermissions().length === 1);
    const before = mock.mockState.pushCalls;
    await add(id, "승인 뒤에 할 말");
    await sleep(50);
    eq("승인을 기다리는 동안 보내지 않는다", [mock.mockState.pushCalls - before, texts(id)], [0, ["승인 뒤에 할 말"]]);
    live.resolvePermission(live.pendingPermissions()[0].id, "allow");
    check(await waitUntil(() => said(id).at(-1) === "승인 뒤에 할 말"), "승인하고 턴이 끝나면 나간다");
  } finally {
    sessionManager.delete(id);
  }
}

console.log("\n=== 열린 질문지 ===");
{
  const { live, id } = mk();
  try {
    mock.mockState.manualReply = true;
    await live.push("정리해 줘");
    await add(id, "질문지 뒤에 할 말");
    mock.lastMockRuntime!.emitRaw({ t: "say", text: "정리\n```aether-questions\n" + JSON.stringify({ questions: [{ id: "q1", text: "어느 쪽?", kind: "single", options: [{ label: "A" }, { label: "B" }] }] }) + "\n```" });
    mock.lastMockRuntime!.emitRaw({ t: "done" });
    await waitUntil(() => !live.isTurnOpen);
    await sleep(50);
    eq("답을 기다리는 질문지를 대기 메시지로 닫지 않는다", [!!(await live.openQuestionnaire()), texts(id), queue.isQueueHeld(id)], [true, ["질문지 뒤에 할 말"], false]);
    await live.push("A로 해 줘");
    mock.lastMockRuntime!.emitRaw({ t: "done" });
    check(await waitUntil(() => said(id).at(-1) === "질문지 뒤에 할 말"), "사람이 답하고 턴이 끝나면 나간다", said(id));
  } finally {
    mock.mockState.manualReply = false;
    sessionManager.delete(id);
  }
}

console.log("\n=== 열린 질문지 위에서 /compact 중 넣은 대기 메시지 ===");
{
  const { live, id, rt } = mk();
  const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRX0AAAAASUVORK5CYII=";
  const qBox = (qid: string) => "확인\n```aether-questions\n" + JSON.stringify({ questions: [{ id: qid, text: "확인?", kind: "check" }] }) + "\n```";
  try {
    mock.mockState.manualReply = true;
    await live.push("체크리스트 내 줘");
    rt.emitRaw({ t: "say", text: qBox("c1") });
    rt.emitRaw({ t: "done" });
    await waitUntil(() => !live.isTurnOpen);
    check(!!(await live.openQuestionnaire()), "질문지가 열려 있다");

    // 입력을 막는 명령 작업(/compact) 시작
    rt.emitCommandOperation({ operationId: "compact-1", state: "started", detail: "압축 중", blocksInput: true });
    const before = mock.mockState.pushCalls;
    const first = await add(id, "압축 중 이미지 요청", { images: [{ media_type: "image/png", data: TINY_PNG }] });
    const second = await add(id, "둘째 요청");
    const third = await add(id, "취소할 요청");
    eq("명령 작업 중에도 대기열에 들어간다(서버 전용 필드는 노출 안 함)", [first.status, "supersedesQuestionnaireId" in (first.body.queue?.items[0] ?? {})], [201, false]);
    const patched = await call("PATCH", `${id}/queue/${first.body.qid}`, { text: "압축 중 이미지 요청 수정" });
    eq("수정해도 성공", patched.status, 200);
    const removed = await call("DELETE", `${id}/queue/${third.body.qid}`);
    eq("취소 응답에도 서버 전용 필드는 없다", [removed.status, "supersedesQuestionnaireId" in (removed.body.item ?? {})], [200, false]);
    await sleep(50);
    eq("명령 작업 중에는 아직 나가지 않는다", [mock.mockState.pushCalls - before, texts(id)], [0, ["압축 중 이미지 요청 수정", "둘째 요청"]]);

    // 명령 작업 완료 → 열려 있던 질문지를 닫고 이미지 포함 메시지가 자동 전송된다
    rt.emitCommandOperation({ operationId: "compact-1", state: "completed", detail: "압축 완료", blocksInput: true });
    check(await waitUntil(() => said(id).at(-1) === "압축 중 이미지 요청 수정"), "명령 작업이 끝나면 바로 자동 전송된다", said(id));
    const lastUser = store.readRecentEvents(id).filter((e) => e.kind === "user_msg").at(-1) as unknown as { text: string; images?: { ref: string }[] };
    eq("이미지도 함께 전송됐고 이전 질문지는 닫혔다", [lastUser?.images?.length, await live.openQuestionnaire(), texts(id)], [1, null, ["둘째 요청"]]);

    // 이 턴이 새 질문지를 만들면, 이전 질문지 때 넣은 둘째 메시지는 새 질문지를 닫지 않는다
    rt.emitRaw({ t: "say", text: qBox("c2") });
    rt.emitRaw({ t: "done" });
    await waitUntil(() => !live.isTurnOpen);
    await sleep(50);
    eq("새 질문지는 이전 대기 메시지로 닫지 않는다", [!!(await live.openQuestionnaire()), texts(id)], [true, ["둘째 요청"]]);
    // 사람이 직접 지금 보내기를 누르면 나간다
    const flushed = await call("POST", `${id}/queue/flush`);
    eq("지금 보내기는 열린 질문지에서도 동작한다", [flushed.status, said(id).at(-1), texts(id)], [200, "둘째 요청", []]);
  } finally {
    mock.mockState.manualReply = false;
    sessionManager.delete(id);
  }
}

console.log("\n=== 여러 화면에 실시간으로 알린다 ===");
{
  const { id, rt } = await mkRunning();
  const ctrls = [new AbortController(), new AbortController()];
  const seen = ["", ""];
  try {
    await add(id, "먼저 있던 말");
    for (const [i, c] of ctrls.entries()) {
      const r = await fetch(`${base}/${id}/stream`, { signal: c.signal });
      void (async () => {
        const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          seen[i] += value;
        }
      })().catch(() => {});
    }
    check(await waitUntil(() => seen.every((s) => /event: caught_up\ndata: .*먼저 있던 말/.test(s))), "연결하면 지금 목록을 받는다");
    await add(id, "나중 말");
    check(await waitUntil(() => seen.every((s) => /event: queue\ndata: .*나중 말/.test(s))), "넣으면 모든 화면이 받는다");
    rt.emitRaw({ t: "done" });
    const last = (s: string) => JSON.parse(s.split("event: queue\ndata: ").at(-1)!.split("\n")[0]) as QueueState;
    check(await waitUntil(() => seen.every((s) => last(s).items.map((it) => it.text).join() === "나중 말")), "서버가 보내면 모든 화면의 목록에서 빠진다");
  } finally {
    for (const c of ctrls) c.abort();
    mock.mockState.manualReply = false;
    sessionManager.delete(id);
  }
}

console.log("\n=== 턴 밖에서 뜬 카드가 닫히면 대기 메시지가 나간다 ===");
{
  const cards = [
    ["권한", (o: RuntimeStartOptions, signal: AbortSignal) => o.onPermission({ toolName: "mock_write", input: {}, toolUseID: "t", signal }), (l: Live) => l.resolvePermission(l.pendingPermissions()[0].id, "allow")],
    ["질문", (o: RuntimeStartOptions, signal: AbortSignal) => o.onQuestion({ toolUseID: "t", questions: [], signal }), (l: Live) => l.resolveQuestion(l.pendingQuestionList()[0].id, [])],
    ["계획", (o: RuntimeStartOptions, signal: AbortSignal) => o.onPlan!({ planId: "p", text: "계획", signal }), (l: Live) => l.resolvePlan(l.pendingPlanList()[0].id, { decision: "cancel" })],
  ] as const;
  for (const [name, open, resolve] of cards) {
    for (const abort of [false, true]) {
      const { live, id, rt } = mk();
      try {
        const ctrl = new AbortController();
        void open((rt as unknown as { opts: RuntimeStartOptions }).opts, ctrl.signal);
        await add(id, "카드 뒤에 할 말");
        await sleep(30);
        eq(`${name}: 카드가 열려 있으면 보내지 않는다`, said(id), []);
        if (abort) ctrl.abort();
        else resolve(live);
        check(await waitUntil(() => said(id).at(-1) === "카드 뒤에 할 말"), `${name}: ${abort ? "취소" : "답"}하면 저절로 나간다`, said(id));
      } finally {
        sessionManager.delete(id);
      }
    }
  }
  const { live, id, rt } = mk();
  try {
    mock.mockState.manualReply = true;
    void (rt as unknown as { opts: RuntimeStartOptions }).opts.onPlan!({ planId: "p", text: "계획", signal: new AbortController().signal });
    await add(id, "대기 말");
    live.resolvePlan(live.pendingPlanList()[0].id, { decision: "revise", message: "수정 글" });
    await waitUntil(() => said(id).length === 1);
    await sleep(50);
    eq("계획 수정: 수정 글이 먼저 나가고 대기 메시지는 기다린다", [said(id), texts(id)], [["수정 글"], ["대기 말"]]);
    rt.emitRaw({ t: "done" });
    check(await waitUntil(() => said(id).at(-1) === "대기 말"), "계획 수정: 그 턴이 끝나면 대기 메시지가 나간다", said(id));
  } finally {
    mock.mockState.manualReply = false;
    sessionManager.delete(id);
  }
}

console.log("\n=== 되감는 중에 넣은 대기 메시지 ===");
for (const added of [true, false]) {
  const { live, id } = mk();
  const realDispose = mock.lastMockRuntime!.dispose.bind(mock.lastMockRuntime);
  let release: () => void = () => {};
  try {
    await live.push("첫 말");
    await waitUntil(() => !live.isTurnOpen);
    const gate = new Promise<void>((r) => (release = r));
    mock.lastMockRuntime!.dispose = () => gate.then(realDispose);
    const seq = store.readRecentEvents(id).find((e) => e.kind === "user_msg")!.seq;
    if (!added) queue.enqueueMessage(id, { text: "원래 있던 말" });
    const before = mock.mockState.pushCalls;
    const rewinding = sessionManager.rewind(id, seq, false);
    if (added) eq("되감는 중에도 대기열에는 들어간다", (await add(id, "되감는 중 넣은 말")).status, 201);
    release();
    await rewinding;
    if (added) {
      check(await waitUntil(() => said(id).includes("되감는 중 넣은 말") && texts(id).length === 0), "되감기가 끝나면 새 실행기로 나간다", [said(id), texts(id)]);
      await sleep(50);
      eq("정확히 한 번", mock.mockState.pushCalls - before, 1);
    } else {
      await sleep(50);
      eq("원래 있던 말은 저절로 나가지 않고 붙들린다", [mock.mockState.pushCalls - before, texts(id), queue.isQueueHeld(id)], [0, ["원래 있던 말"], true]);
    }
  } finally {
    release();
    sessionManager.delete(id);
  }
}

console.log("\n=== 실제 실행기의 /compact 중 대기 메시지 ===");
const done = (id: string) => store.readRecentEvents(id).find((e) => e.kind === "command_operation" && (e as unknown as { state: string }).state !== "started") as unknown as { seq: number; state: string } | undefined;

/** 진짜 ClaudeRuntime에 가짜 SDK 스트림만 끼운다(생성자는 SDK 프로세스를 띄우므로 우회한다). */
function fakeClaude(opts: RuntimeStartOptions) {
  const msgs: unknown[] = [];
  const pushed: string[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  const qh = {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (msgs.length) yield msgs.shift();
        else if (ended) return;
        else await new Promise<void>((r) => (wake = r));
      }
    },
    supportedCommands: async () => [],
    supportedModels: async () => [],
    getContextUsage: async () => ({ totalTokens: 0, maxTokens: 0 }),
    interrupt: async () => {},
  };
  const end = () => ((ended = true), wake?.());
  const rt = Object.assign(Object.create(ClaudeRuntime.prototype), {
    provider: "claude", capabilities: mock.lastMockRuntime?.capabilities, opts, qh, idle: true, commandOperation: null,
    permissionMode: "manual", autoStart: Promise.resolve(), input: { push: (t: string) => pushed.push(t), close: end },
  });
  const feed = (msg: object) => (msgs.push({ session_id: "s", uuid: "u", ...msg }), wake?.());
  return { rt, pushed, feed, end };
}

async function compactSession(provider: "claude" | "codex") {
  let claude: ReturnType<typeof fakeClaude> | undefined;
  const restore = __registerProviderForTest({
    ...mock.mockEntry,
    id: provider,
    codec: provider === "claude" ? claudeCodec : codexCodec,
    isValidResumeKey: () => true,
    createRuntime: (opts) => (provider === "claude" ? (claude = fakeClaude(opts)).rt : new CodexRuntime(opts)),
  });
  const live = sessionManager.create({ cwd: ROOT, provider });
  restore();
  const rt = (live as unknown as { runtime: InstanceType<typeof CodexRuntime> }).runtime;
  const server = (rt as unknown as { server: { request: (m: string, p?: unknown) => Promise<unknown> } }).server;
  if (provider === "codex") {
    await rt.handshake();
    await server.request("test/compactHold", {});
  }
  eq(`${provider}: /compact를 받는다`, (await live.executeCommand({ name: "compact", arguments: "" })).accepted, true);
  return { live, id: live.id, claude, server };
}

for (const provider of ["claude", "codex"] as const) {
  const s = await compactSession(provider);
  try {
    await add(s.id, "@@slow@@ 압축 뒤 말");
    if (s.claude) s.claude.feed({ type: "system", subtype: "status", status: null, compact_result: "success" });
    await sleep(200); // Codex는 가짜 서버가 30ms 뒤에 완료 항목을 보낸다
    eq(`${provider}: 결과 신호만으로는 보내지 않는다`, [said(s.id), texts(s.id).length, done(s.id)], [[], 1, undefined]);
    if (s.claude) s.claude.feed({ type: "result", subtype: "success", is_error: false, result: "" });
    else await s.server.request("test/compactRelease");
    check(await waitUntil(() => said(s.id).length === 1), `${provider}: 턴 종료 뒤 대기 메시지가 나간다`, said(s.id));
    await sleep(100);
    const userSeq = store.readRecentEvents(s.id).find((e) => e.kind === "user_msg")!.seq;
    eq(`${provider}: 완료 사건이 먼저이고 새 턴은 열린 채다`, [done(s.id)?.state, done(s.id)!.seq < userSeq, s.live.isTurnOpen], ["completed", true, true]);
  } finally {
    sessionManager.delete(s.id);
  }
}
for (const provider of ["claude", "codex"] as const) {
  const s = await compactSession(provider);
  try {
    await add(s.id, "실행기가 죽어도 남을 말");
    await sleep(100);
    if (s.claude) s.claude.end();
    else await s.server.request("test/crash").catch(() => {});
    await waitUntil(() => s.live.isEnded);
    await sleep(100);
    eq(`${provider}: 압축 중 실행기가 죽으면 대기 메시지가 붙들려 남는다`, [done(s.id)?.state, said(s.id), texts(s.id), queue.isQueueHeld(s.id)], ["failed", [], ["실행기가 죽어도 남을 말"], true]);
  } finally {
    sessionManager.delete(s.id);
  }
}

server.close();
unregister();
fs.rmSync(DATA, { recursive: true, force: true });
fs.rmSync(ROOT, { recursive: true, force: true });
console.log(`\n${fail === 0 ? "✅" : "❌"} message_queue: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
