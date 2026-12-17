/**
 * 터미널 뷰 전환 상태 기계 — 막힘 사유, 동시 사용 잠금, 진입·복귀 순서, 기록 가져오기, 부팅 복원, 종료.
 * 가짜 provider와 가짜 TUI(실제 PTY)만 쓴다. 모델 호출 0, 운영 데이터 없음(임시 폴더).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-terminal-transition-data-")));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-terminal-transition-root-")));
process.env.AETHER_DATA_DIR = DATA;
process.env.AETHER_PROJECT_ROOT = ROOT;

const { sessionManager, TerminalActiveError, TerminalBlockedError } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("terminal_transition");
const store = await import("../sessions/persistence");
const mock = await import("./support/mockProvider");
const { __registerProviderForTest } = await import("../providers/registry");
const { TerminalCursorLostError } = await import("../providers/types");
const ar = await import("../sessions/autoResume");
const { st } = await import("../i18n");
const { TERMINAL_LIMITS } = await import("../sessions/terminal/terminalRun");

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  cond ? pass++ : fail++;
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitUntil(cond: () => boolean, ms = 6000): Promise<boolean> {
  for (const t0 = Date.now(); Date.now() - t0 < ms; ) {
    if (cond()) return true;
    await sleep(20);
  }
  return cond();
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const MIN = 60_000;
const later = () => Date.now() + 31 * MIN;
const REQ = { clientId: "client-test-01", cols: 80, rows: 24 };
// 시험이 띄운 모든 터미널 프로세스. 끝에서 하나도 안 남았는지 본다.
const allPids: number[] = [];

// 대화 실행기 수를 센다. dispose가 느린 자식 프로세스를 흉내 내, 순서(잠들기 끝난 뒤 터미널 띄우기)를 드러낸다.
let runtimes = 0;
const entry = {
  ...mock.mockEntry,
  createRuntime: (opts: never) => {
    const r = new mock.MockRuntime(opts);
    runtimes += 1;
    const dispose = r.dispose.bind(r);
    r.dispose = async () => {
      await sleep(150);
      await dispose();
      runtimes -= 1;
    };
    return r;
  },
};
const unregister = __registerProviderForTest(entry);

// 가짜 터미널 launch를 시험이 조절한다.
const term = mock.mockServices.terminal;
const origLaunch = term.launch.bind(term);
let launchArgs: string[] = [];
let launchFail = false;
let launchDelay = 0;
let launchSeen: { runtimes: number; live: boolean } | undefined;
term.launch = async (o) => {
  launchSeen = { runtimes, live: !!sessionManager.get(o.sessionId) };
  if (launchDelay) await sleep(launchDelay);
  if (launchFail) throw new Error("launch boom");
  const l = await origLaunch(o);
  return { ...l, args: [...l.args, ...launchArgs], env: { PATH: process.env.PATH } };
};

const histCalls = () => mock.mockState.terminalCalls.filter((c) => c.op === "history");
const launchCalls = () => mock.mockState.terminalCalls.filter((c) => c.op === "launch");
const kinds = (id: string) => store.readRecentEvents(id).map((e) => (e.kind === "notice" ? `notice:${(e as { notice: string }).notice}` : e.kind === mock.MOCK_PROVIDER ? `mock:${(e as unknown as { msg: { t: string } }).msg.t}` : e.kind));
const metaOf = (id: string) => store.loadMeta(id);
function reset() {
  mock.mockState.terminalHistory.length = 0;
  mock.mockState.terminalCalls.length = 0;
  launchArgs = [];
  launchFail = false;
  launchDelay = 0;
  sessionManager.terminalImportRetryMs = 20;
}
/** 한 턴을 마친 세션. asleep이면 디스크로 잠재운다. */
async function session(asleep: boolean, opts: { model?: string; permissionMode?: "manual" | "edits" } = {}) {
  const live = sessionManager.create({ cwd: ROOT, provider: mock.MOCK_PROVIDER, ...opts });
  await live.push("첫 질문");
  await waitUntil(() => !live.isTurnOpen);
  if (asleep) {
    await sessionManager.sweepIdle(later());
    await sessionManager.settledSleep(live.id);
  }
  return live.id;
}
async function enter(id: string) {
  const r = await sessionManager.enterTerminal(id, REQ);
  const pid = sessionManager.terminalRunOf(id)?.pid;
  if (pid) allPids.push(pid);
  return r;
}
async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
    return undefined;
  } catch (e) {
    return e;
  }
}
const codeOf = (e: unknown) => (e instanceof TerminalBlockedError ? e.code : String(e));
const diskEntry = (id: string) => (sessionManager as unknown as { disk: Map<string, { meta: Record<string, unknown>; slept?: boolean; status: string }> }).disk.get(id)!;
const slots = () => (sessionManager as unknown as { terminals: Map<string, unknown> }).terminals;

try {
  console.log("\n=== 막힘 사유 ===");
  {
    reset();
    const id = await session(true);
    check(sessionManager.terminalBlockReason(id) === undefined, "쉬는 세션은 막힘 사유가 없다");
    sessionManager.updateDiskMeta(id, { archivedAt: Date.now() });
    check(sessionManager.terminalBlockReason(id) === "archived", "보관한 세션: archived");
    check(codeOf(await rejection(sessionManager.enterTerminal(id, REQ))) === "archived" && !slots().has(id), "막히면 진입이 사유 코드로 거절되고 슬롯을 잡지 않는다");
    sessionManager.updateDiskMeta(id, { archivedAt: undefined });
    diskEntry(id).meta.isolation = { mcpServers: {} };
    check(sessionManager.terminalBlockReason(id) === "isolated", "격리 세션: isolated");
    delete diskEntry(id).meta.isolation;
    const key = diskEntry(id).meta.resumeKey;
    delete diskEntry(id).meta.resumeKey;
    check(sessionManager.terminalBlockReason(id) === "no_resume_key", "이어갈 식별자 없음: no_resume_key");
    diskEntry(id).meta.resumeKey = key;
    {
      const fresh = sessionManager.create({ cwd: ROOT, provider: mock.MOCK_PROVIDER });
      fresh.resumeKey = "fresh-key"; // provider가 시작 때 식별자를 먼저 준 상태
      check(sessionManager.terminalBlockReason(fresh.id) === "no_resume_key", "식별자가 있어도 사람 말이 없는 새 세션: no_resume_key");
      sessionManager.delete(fresh.id);
    }
    {
      // 명령줄 인자로 가는 값이 옵션 모양이면 띄우기 전에 거절한다
      const keep = diskEntry(id).meta.resumeKey;
      diskEntry(id).meta.resumeKey = "--dangerous";
      const e = await rejection(sessionManager.enterTerminal(id, REQ));
      diskEntry(id).meta.resumeKey = keep;
      check(codeOf(e) === "launch_failed" && !slots().has(id), "-로 시작하는 resumeKey는 launch_failed로 거절된다", codeOf(e));
    }
    sessionManager.updateDiskMeta(id, { handoffJob: { state: "writing", requestedAt: 1 } });
    check(sessionManager.terminalBlockReason(id) === "handoff", "인계서 쓰는 중: handoff");
    sessionManager.updateDiskMeta(id, { handoffJob: undefined });
    sessionManager.updateDiskMeta(id, { autoResume: { action: { type: "send", text: "x" }, attempts: 0, at: Date.now() + 3600_000 } });
    check(sessionManager.terminalBlockReason(id) === "auto_resume", "자동 재개 예약(시각 있음): auto_resume");
    sessionManager.updateDiskMeta(id, { autoResume: { action: { type: "send", text: "x" }, attempts: 1 } });
    check(sessionManager.terminalBlockReason(id) === "auto_resume", "자동 재개 보내고 기다리는 중: auto_resume");
    sessionManager.updateDiskMeta(id, { autoResume: { action: { type: "send", text: "x" }, attempts: 3, gaveUp: true } });
    check(sessionManager.terminalBlockReason(id) === undefined, "포기한 예약은 막지 않는다");
    sessionManager.updateDiskMeta(id, { autoResume: undefined });

    // 살아 있는 세션: 일하는 중, 카드 대기, 뒤 작업
    const live = sessionManager.create({ cwd: ROOT, provider: mock.MOCK_PROVIDER });
    await live.push("첫 질문");
    await waitUntil(() => !live.isTurnOpen);
    check(sessionManager.terminalBlockReason(live.id) === undefined, "쉬는 살아 있는 세션은 막힘 사유가 없다");
    mock.mockState.manualReply = true;
    await live.push("대답 없는 턴");
    check(sessionManager.terminalBlockReason(live.id) === "busy", "턴이 열려 있으면 busy");
    mock.mockState.manualReply = false;
    sessionManager.delete(live.id);

    const waiting = sessionManager.create({ cwd: ROOT, provider: mock.MOCK_PROVIDER });
    await waiting.push("ASK:/tmp/x");
    await waitUntil(() => waiting.pendingPermissions().length > 0);
    check(sessionManager.terminalBlockReason(waiting.id) === "waiting", "승인 카드 대기: waiting");
    sessionManager.delete(waiting.id);

    const bg = sessionManager.create({ cwd: ROOT, provider: mock.MOCK_PROVIDER });
    await bg.push("첫 질문");
    await waitUntil(() => !bg.isTurnOpen);
    mock.lastMockRuntime!.emitRaw({ t: "bg", tasks: ["b1"] });
    await waitUntil(() => bg.backgroundTasks.length > 0);
    check(sessionManager.terminalBlockReason(bg.id) === "background", "뒤 작업: background");
    sessionManager.delete(bg.id);

    // 개수 제한
    const fake = Array.from({ length: TERMINAL_LIMITS.maxTerminals }, (_, i) => `fake-limit-${i}`);
    for (const f of fake) slots().set(f, { phase: "running" });
    check(sessionManager.terminalBlockReason(id) === "limit", "열린 터미널이 8개면 limit");
    for (const f of fake) slots().delete(f);
    check(sessionManager.terminalBlockReason(id) === undefined, "슬롯을 비우면 다시 열 수 있다");

    // 기록 읽기·실행 정보 실패
    mock.mockState.terminalHistory.push(new Error("기록 읽기 실패"));
    check(codeOf(await rejection(sessionManager.enterTerminal(id, REQ))) === "history_unavailable", "진입 커서를 못 읽으면 history_unavailable");
    check(!slots().has(id) && metaOf(id)?.terminal === undefined && launchCalls().length === 0, "실패하면 슬롯·meta가 깨끗하고 launch는 부르지 않는다");
    launchFail = true;
    check(codeOf(await rejection(sessionManager.enterTerminal(id, REQ))) === "launch_failed", "launch가 던지면 launch_failed");
    launchFail = false;
    sessionManager.delete(id);
  }

  console.log("\n=== 동시 진입과 동시 사용 잠금 ===");
  {
    reset();
    const id = await session(true);
    const [a, b] = await Promise.allSettled([sessionManager.enterTerminal(id, REQ), sessionManager.enterTerminal(id, REQ)]);
    allPids.push(sessionManager.terminalRunOf(id)!.pid!);
    check(a.status === "fulfilled" && b.status === "rejected" && codeOf((b as PromiseRejectedResult).reason) === "transitioning", "같은 세션 동시 진입 2회: 하나만 성공하고 다른 하나는 transitioning", [a.status, b.status]);
    check(histCalls().length === 1 && launchCalls().length === 1, "실제 진입은 한 번만 일어난다");
    check((await sessionManager.enterTerminal(id, REQ)) === "already", "이미 열려 있으면 already");
    await sessionManager.exitTerminal(id);
    sessionManager.delete(id);
  }
  {
    // 슬롯이 유일한 잠금이다(provider 자체 잠금이 없는 경우에도 같은 대화를 두 곳에서 쓰지 않는다)
    reset();
    const id = await session(true);
    launchDelay = 150;
    const pending = sessionManager.enterTerminal(id, REQ);
    // await 없이 바로: 슬롯은 동기로 잡혀 있어야 한다
    check(sessionManager.terminalPhaseOf(id) === "starting", "진입 직후(await 전) 슬롯이 starting으로 잡힌다");
    check(((): boolean => { try { sessionManager.getOrResume(id); return false; } catch (e) { return e instanceof TerminalActiveError; } })(), "starting 중 getOrResume이 동기로 TerminalActiveError(동시 사용 잠금: provider 잠금이 없는 Codex에서도 이것이 유일한 잠금)");
    check(sessionManager.get(id) === undefined && runtimes === 0, "starting 중 대화 실행기가 뜨지 않는다");
    await pending;
    allPids.push(sessionManager.terminalRunOf(id)!.pid!);
    check(sessionManager.terminalPhaseOf(id) === "running", "진입이 끝나면 running");
    check(((): boolean => { try { sessionManager.getOrResume(id); return false; } catch (e) { return e instanceof TerminalActiveError; } })(), "running 중 getOrResume이 TerminalActiveError");
    const pushes = mock.mockState.pushCalls;
    const exiting = sessionManager.exitTerminal(id);
    check(sessionManager.terminalPhaseOf(id) === "stopping", "닫기를 시작하면 바로 stopping");
    check(((): boolean => { try { sessionManager.getOrResume(id); return false; } catch (e) { return e instanceof TerminalActiveError; } })(), "stopping 중 getOrResume이 TerminalActiveError");
    await exiting;
    check(sessionManager.terminalPhaseOf(id) === undefined && mock.mockState.pushCalls === pushes, "닫힌 뒤 슬롯이 없고 그동안 대화 실행기에 입력이 가지 않았다");
    check(((): boolean => { try { return !!sessionManager.getOrResume(id); } catch { return false; } })(), "닫힌 뒤에는 대화를 다시 이어 갈 수 있다");
    sessionManager.delete(id);

    // 살아 있는 세션도 await 없이 바로 잠긴다
    const liveId = await session(false);
    const p2 = sessionManager.enterTerminal(liveId, REQ);
    check(((): boolean => { try { sessionManager.getOrResume(liveId); return false; } catch (e) { return e instanceof TerminalActiveError; } })(), "살아 있는 세션도 진입 직후 동기로 잠긴다");
    await p2;
    allPids.push(sessionManager.terminalRunOf(liveId)!.pid!);
    await sessionManager.exitTerminal(liveId);
    sessionManager.delete(liveId);
  }

  console.log("\n=== 살아 있는 세션: 잠들기가 끝난 뒤에 터미널을 띄운다 ===");
  {
    reset();
    const id = await session(false);
    check(runtimes === 1, "시작 전 대화 실행기 하나");
    await enter(id);
    check(launchSeen?.runtimes === 0 && launchSeen.live === false, "launch 시점에 대화 실행기가 모두 내려가 있다", launchSeen);
    check(sessionManager.get(id) === undefined, "터미널 동안 세션은 디스크 세션이다");
    await sessionManager.exitTerminal(id);
    sessionManager.delete(id);
  }

  console.log("\n=== 작업 대기열과 자동 재개 ===");
  {
    reset();
    const id = await session(true);
    await enter(id);
    ar.writeAutoResumeSettings({ enabled: true });
    sessionManager.updateDiskMeta(id, { autoResume: { action: { type: "send", text: "이어서" }, attempts: 0, at: Date.now() - 1000 } });
    const before = Date.now();
    const pushed = mock.mockState.pushCalls;
    await sessionManager.fireAutoResume(id);
    const at = sessionManager.getAutoResume(id)?.at ?? 0;
    check(at >= before + 55_000 && at <= before + 70_000, "자동 재개는 터미널 동안 60초 미룬다", at - before);
    check(mock.mockState.pushCalls === pushed && sessionManager.get(id) === undefined, "미루는 동안 대화 실행기를 띄우지 않는다");
    sessionManager.cancelAutoResume(id);
    await sessionManager.exitTerminal(id);
    sessionManager.delete(id);
  }

  console.log("\n=== 세션 삭제 ===");
  {
    reset();
    const id = await session(true);
    await enter(id);
    const pid = sessionManager.terminalRunOf(id)!.pid!;
    const calls = histCalls().length;
    sessionManager.delete(id);
    check(sessionManager.terminalPhaseOf(id) === undefined, "삭제하면 슬롯이 바로 사라진다");
    check(await waitUntil(() => !alive(pid)), "삭제하면 터미널 프로세스가 사라진다");
    await sleep(100);
    check(histCalls().length === calls, "삭제는 기록을 가져오지 않는다(history 호출 없음)");
    check(!sessionManager.list().some((s) => s.id === id), "목록에서도 사라진다");
  }

  console.log("\n=== 자진 종료 → 자동 복귀, 기록 가져오기 ===");
  {
    reset();
    const id = await session(true, { model: "m-saved", permissionMode: "edits" });
    mock.mockState.terminalHistory.push({ events: [{ kind: "user_msg", text: "이전 대화" }], cursor: "c1" });
    mock.mockState.terminalHistory.push({
      events: [
        ({ kind: "user_msg", text: "터미널에서 한 말", images: [{ media_type: "image/png", data: "A".repeat(600) }] }) as never,
        { kind: mock.MOCK_PROVIDER, msg: { t: "peek", text: "조각" } },
        { kind: mock.MOCK_PROVIDER, msg: { t: "say", text: "비밀 읽음", touchedSecret: true } },
        { kind: mock.MOCK_PROVIDER, msg: { t: "say", text: "그 다음 글" } },
        { kind: mock.MOCK_PROVIDER, msg: { t: "done" } },
      ],
      cursor: "c2",
    });
    launchArgs = ["exit-after", "400"];
    const t0 = Date.now();
    await enter(id);
    check(metaOf(id)?.terminal?.cursor === "c1" && typeof metaOf(id)?.terminal?.token === "string" && typeof metaOf(id)?.terminal?.pid === "number", "터미널 동안 meta에 커서·표지·pid가 남는다");
    check(sessionManager.list().find((s) => s.id === id)?.terminal === "running", "목록에 터미널 상태가 실린다");
    check(await waitUntil(() => sessionManager.terminalPhaseOf(id) === undefined), "프로그램이 스스로 끝나면 자동으로 돌아온다");
    const h = histCalls();
    check(h.length === 2 && h[0].op === "history" && h[0].since === undefined && h[1].op === "history" && h[1].since === "c1", "history는 진입 때 1번(커서 없음), 복귀 때 1번(진입 커서로)", h.map((c) => (c as { since?: string }).since));
    const ks = kinds(id);
    const iStart = ks.indexOf("notice:terminal_started");
    const iEnd = ks.lastIndexOf("notice:terminal_ended");
    const between = ks.slice(iStart + 1, iEnd);
    check(iStart >= 0 && iEnd > iStart, "terminal_started와 terminal_ended가 기록에 있다", ks);
    check(JSON.stringify(between) === JSON.stringify(["user_msg", "mock:say", "mock:say", "mock:done"]), "두 안내 사이에 사람 말과 원본 사건이 순서대로 있고 라이브 전용 사건은 빠진다", between);
    const events = store.readRecentEvents(id);
    const userMsg = events.find((e) => e.kind === "user_msg" && (e as { text: string }).text === "터미널에서 한 말") as unknown as { images: { data: string }[] } | undefined;
    check(!!userMsg && userMsg.images[0].data.length < 600, "사람 말의 첨부 이미지는 저장 규칙대로 줄여 저장된다", userMsg?.images[0].data.length);
    const says = events.filter((e) => e.kind === mock.MOCK_PROVIDER && (e as unknown as { msg: { t: string } }).msg.t === "say") as unknown as { msg: { text: string } }[];
    check(says.length === 3 && says[2].msg.text === mock.MOCK_REDACTED, "provider의 영속 축소기가 가져온 사건에도 적용된다", says.map((s) => s.msg.text));
    check(events.find((e) => e.kind === "notice" && (e as { notice: string }).notice === "terminal_ended") !== undefined && (events[events.length - 1] as { detail?: string }).detail === st("notice.terminal.ended"), "복귀 안내는 성공 문구");
    check(metaOf(id)?.terminal === undefined && diskEntry(id).meta.terminal === undefined, "meta 표시가 지워진다");
    const item = sessionManager.list().find((s) => s.id === id);
    check(item?.terminal === undefined && item?.status === "ended" && sessionManager.get(id) === undefined && diskEntry(id).slept === true, "세션은 잠든 상태로 돌아온다");
    check((item?.lastInputAt ?? 0) >= t0, "사람 말이 있으면 마지막 입력 시각을 갱신한다");
    // 다음 깨우기는 저장된 모델·권한으로 실행기를 띄운다
    const lc = launchCalls()[0] as { opts: { model?: string; permissionMode: string } };
    check(lc.opts.model === "m-saved" && lc.opts.permissionMode === "edits", "터미널은 디스크 meta의 모델·권한으로 띄운다", lc.opts);
    const woke = sessionManager.getOrResume(id);
    await waitUntil(() => mock.lastMockRuntime?.model === "m-saved");
    check(woke.model === "m-saved" && mock.lastMockRuntime?.model === "m-saved" && mock.lastMockRuntime?.permissionMode === "edits", "복귀 뒤 다음 깨우기가 저장된 모델·권한으로 실행기를 띄운다", [mock.lastMockRuntime?.model, mock.lastMockRuntime?.permissionMode]);
    sessionManager.delete(id);
  }

  console.log("\n=== 닫기와 자진 종료가 겹쳐도 가져오기는 한 번 ===");
  {
    reset();
    const id = await session(true);
    mock.mockState.terminalHistory.push({ events: [{ kind: "user_msg", text: "이전 대화" }], cursor: "c1" });
    mock.mockState.terminalHistory.push({ events: [{ kind: "user_msg", text: "한 번만" }], cursor: "c2" });
    await enter(id);
    const [r1, r2] = await Promise.all([sessionManager.exitTerminal(id), sessionManager.exitTerminal(id)]);
    await sleep(200);
    check(histCalls().length === 2, "history는 진입 1 + 복귀 1회뿐이다", histCalls().length);
    check(r1.imported === 1 && r2.imported === 1, "두 요청이 같은 결과를 받는다", [r1, r2]);
    const ks = kinds(id);
    check(ks.filter((k) => k === "notice:terminal_ended").length === 1 && ks.filter((k) => k === "user_msg").length === 2, "복귀 안내와 가져온 사건이 한 번씩만 기록된다", ks);
    check(codeOf(await rejection(sessionManager.exitTerminal(id))) === "terminal_inactive", "열려 있지 않으면 terminal_inactive");
    sessionManager.delete(id);
  }

  console.log("\n=== 가져오기 실패 ===");
  {
    reset();
    const id = await session(true);
    mock.mockState.terminalHistory.push({ events: [{ kind: "user_msg", text: "이전 대화" }], cursor: "c1" }, new Error("1차 실패"), { events: [{ kind: "user_msg", text: "재시도 뒤 성공" }], cursor: "c2" });
    await enter(id);
    const r = await sessionManager.exitTerminal(id);
    check(histCalls().length === 3 && r.imported === 1 && !r.importFailed, "한 번 실패하면 짧은 지연 뒤 1회 다시 읽어 성공한다", [histCalls().length, r]);
    sessionManager.delete(id);
  }
  {
    reset();
    const id = await session(true);
    mock.mockState.terminalHistory.push({ events: [{ kind: "user_msg", text: "이전 대화" }], cursor: "c1" }, new Error("1차"), new Error("2차"));
    await enter(id);
    const r = await sessionManager.exitTerminal(id);
    const last = store.readRecentEvents(id).at(-1) as { notice?: string; detail?: string };
    check(histCalls().length === 3 && r.importFailed === true && r.imported === 0, "두 번 다 실패하면 실패로 끝난다(재시도는 1회뿐)", [histCalls().length, r]);
    check(last.notice === "terminal_ended" && last.detail === st("notice.terminal.importFailed"), "기록에는 가져오기 실패 문구가 남는다", last);
    check(sessionManager.terminalPhaseOf(id) === undefined && metaOf(id)?.terminal === undefined, "실패해도 슬롯과 meta 표시는 정리된다");
    sessionManager.delete(id);
  }
  {
    reset();
    const id = await session(true);
    mock.mockState.terminalHistory.push({ events: [{ kind: "user_msg", text: "이전 대화" }], cursor: "c1" }, new TerminalCursorLostError("커서 없음"));
    await enter(id);
    const before = store.readRecentEvents(id).length;
    const r = await sessionManager.exitTerminal(id);
    const after = store.readRecentEvents(id);
    check(histCalls().length === 2 && r.importFailed === true, "커서를 못 찾으면 재시도 없이 실패한다", histCalls().length);
    check(after.length === before + 1 && (after.at(-1) as { notice?: string }).notice === "terminal_ended", "커서를 못 찾으면 아무것도 쓰지 않고 실패 안내만 남긴다", after.length - before);
    sessionManager.delete(id);
  }

  console.log("\n=== 시작 실패 ===");
  {
    // 프로그램 실행이 실패하는 경우를 PTY 실행부 대신 가짜 실행 단위로 재현한다
    const { TerminalRun } = await import("../sessions/terminal/terminalRun");
    const realCreate = TerminalRun.create;
    for (const [code, expected] of [["unavailable", "unavailable"], ["spawn_failed", "launch_failed"]] as const) {
      reset();
      const id = await session(true);
      TerminalRun.create = (async () => ({ started: async () => { throw Object.assign(new Error("spawn boom"), { code }); } })) as never;
      const e = await rejection(sessionManager.enterTerminal(id, REQ));
      TerminalRun.create = realCreate;
      const ks = kinds(id);
      const last = store.readRecentEvents(id).at(-1) as { notice?: string; detail?: string };
      check(codeOf(e) === expected, `실행 실패(${code})는 ${expected} 코드로 거절된다`, codeOf(e));
      check(ks.at(-2) === "notice:terminal_started" && last.notice === "terminal_ended" && last.detail === st("notice.terminal.startFailed"), "시작 안내를 남긴 뒤라면 시작 실패 문구로 닫는다", ks.slice(-3));
      check(!slots().has(id) && metaOf(id)?.terminal === undefined, "슬롯과 meta가 깨끗하다");
      check(sessionManager.get(id) === undefined && sessionManager.list().find((s) => s.id === id)?.terminal === undefined, "잠든 대화 세션으로 남는다");
      check(((): boolean => { try { return !!sessionManager.getOrResume(id); } catch { return false; } })(), "다시 대화로 이어 갈 수 있다");
      sessionManager.delete(id);
    }
  }

  console.log("\n=== 대화가 없는 식별자로는 진입하지 않는다 ===");
  {
    reset();
    const id = await session(true);
    mock.mockState.terminalHistory.push({ events: [], cursor: "c0" });
    const before = kinds(id).length;
    const e = await rejection(sessionManager.enterTerminal(id, REQ));
    check(codeOf(e) === "no_resume_key", "provider 기록이 비어 있으면 no_resume_key로 막힌다", codeOf(e));
    check(!slots().has(id) && metaOf(id)?.terminal === undefined && kinds(id).length === before, "슬롯·meta·안내가 남지 않는다", kinds(id).slice(-2));
    check(!mock.mockState.terminalCalls.some((c) => c.op === "launch"), "프로그램은 띄우지 않는다");
    sessionManager.delete(id);
  }

  console.log("\n=== 금방 스스로 끝났고 가져올 것이 없으면 바로 종료 안내 ===");
  {
    reset();
    const id = await session(true);
    launchArgs = ["exit-after", "100"];
    await enter(id);
    check(await waitUntil(() => sessionManager.terminalPhaseOf(id) === undefined), "자진 종료로 복귀한다");
    const last = store.readRecentEvents(id).at(-1) as { notice?: string; detail?: string };
    check(last.notice === "terminal_ended" && last.detail === st("notice.terminal.quickExit"), "바로 종료 문구가 남는다", last);
    sessionManager.delete(id);
  }

  console.log("\n=== 이름 변경이 터미널 표시를 보존한다 ===");
  {
    reset();
    const id = await session(true);
    await enter(id);
    check(sessionManager.setName(id, "새 이름") === true, "터미널 동안 이름을 바꿀 수 있다");
    check(metaOf(id)?.terminal?.cursor !== undefined && metaOf(id)?.name === "새 이름", "meta의 터미널 표시가 그대로 있다", metaOf(id)?.terminal);
    await sessionManager.exitTerminal(id);
    check(metaOf(id)?.name === "새 이름" && metaOf(id)?.terminal === undefined, "복귀 뒤에도 이름은 남고 표시는 없다");
    sessionManager.delete(id);
  }

  console.log("\n=== 부팅 복원 ===");
  {
    reset();
    const id = await session(true);
    sessionManager.appendDetached(id, { kind: "notice", notice: "terminal_started" });
    const m = metaOf(id)!;
    store.saveMeta({ ...m, terminal: { startedAt: Date.now() - 1000, cursor: "c0", token: "orphan-token", pid: 2_000_000_000 } });
    mock.mockState.terminalHistory.push({ events: [{ kind: "user_msg", text: "서버가 죽은 사이" }], cursor: "c9" });
    sessionManager.restoreFromDisk();
    check(sessionManager.terminalPhaseOf(id) === "stopping", "meta에 표시가 있으면 stopping으로 복원된다");
    check(((): boolean => { try { sessionManager.getOrResume(id); return false; } catch (e) { return e instanceof TerminalActiveError; } })(), "복구가 끝날 때까지 getOrResume이 막힌다");
    check(await waitUntil(() => sessionManager.terminalPhaseOf(id) === undefined), "정리와 가져오기가 끝나면 슬롯이 사라진다");
    const h = histCalls();
    check(h.length === 1 && (h[0] as { since?: string }).since === "c0", "meta에 저장된 커서로 한 번 가져온다", h);
    const ks = kinds(id);
    check(ks.at(-2) === "user_msg" && ks.at(-1) === "notice:terminal_ended", "가져온 사건 뒤에 복귀 안내가 남는다", ks.slice(-3));
    check(metaOf(id)?.terminal === undefined && sessionManager.terminalBlockReason(id) === undefined, "meta 표시가 지워지고 다시 쓸 수 있다");
    sessionManager.delete(id);
  }
  {
    reset();
    const id = await session(true);
    sessionManager.appendDetached(id, { kind: "notice", notice: "terminal_ended", detail: "이미 가져옴" });
    store.saveMeta({ ...metaOf(id)!, terminal: { startedAt: Date.now() - 1000, cursor: "c0", token: "orphan-token", pid: 2_000_000_000 } });
    sessionManager.restoreFromDisk();
    check(await waitUntil(() => sessionManager.terminalPhaseOf(id) === undefined), "꼬리가 terminal_ended면 슬롯이 정리된다");
    check(histCalls().length === 0 && kinds(id).filter((k) => k === "notice:terminal_ended").length === 1, "이미 가져온 터미널은 다시 가져오지 않는다");
    check(metaOf(id)?.terminal === undefined, "meta 표시는 지워진다");
    sessionManager.delete(id);
  }

  console.log("\n=== 작업 폴더·provider 재확인과 시작 순서 ===");
  {
    reset();
    // 작업 폴더가 지워진 세션은 진입을 거절하고 슬롯·meta·안내를 남기지 않는다.
    const gone = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-terminal-gone-")));
    const live = sessionManager.create({ cwd: gone, provider: mock.MOCK_PROVIDER });
    await live.push("첫 질문");
    await waitUntil(() => !live.isTurnOpen);
    await sessionManager.sweepIdle(later());
    await sessionManager.settledSleep(live.id);
    fs.rmSync(gone, { recursive: true, force: true });
    const before = kinds(live.id).length;
    check(codeOf(await rejection(sessionManager.enterTerminal(live.id, REQ))) === "launch_failed", "작업 폴더가 없으면 launch_failed로 거절된다");
    check(!slots().has(live.id) && metaOf(live.id)?.terminal === undefined && launchCalls().length === 0 && histCalls().length === 0, "슬롯·meta가 깨끗하고 기록·launch를 부르지 않는다");
    check(kinds(live.id).length === before, "시작 안내도 남기지 않는다");
    sessionManager.delete(live.id);

    // 등록되지 않은 provider는 unavailable.
    const id = await session(true);
    diskEntry(id).meta.provider = "unregistered-provider";
    check(codeOf(await rejection(sessionManager.enterTerminal(id, REQ))) === "unavailable" && !slots().has(id), "등록 안 된 provider는 unavailable");
    diskEntry(id).meta.provider = mock.MOCK_PROVIDER;
    sessionManager.delete(id);

    // 시작 안내를 쓰는 순간에 되돌아올 커서가 이미 저장돼 있다.
    const id2 = await session(true);
    const orig = sessionManager.appendDetachedDurable.bind(sessionManager);
    let seen: unknown;
    sessionManager.appendDetachedDurable = (async (sid: string, ev: { kind: string; notice?: string }) => {
      if (ev.notice === "terminal_started") seen = metaOf(sid)?.terminal;
      return orig(sid, ev as never);
    }) as never;
    await enter(id2);
    sessionManager.appendDetachedDurable = orig;
    check((seen as { cursor?: string } | undefined)?.cursor !== undefined, "시작 안내보다 먼저 커서가 meta에 저장된다", seen);
    check(metaOf(id2)?.terminal?.pid !== undefined && metaOf(id2)?.terminal?.token !== "", "띄운 뒤 pid와 token이 보충된다");
    await sessionManager.exitTerminal(id2);
    sessionManager.delete(id2);

    // 안내만 남기고 서버가 죽은 흔적(pid 없음)도 부팅 복구가 닫는다.
    const id3 = await session(true);
    sessionManager.appendDetached(id3, { kind: "notice", notice: "terminal_started" });
    store.saveMeta({ ...metaOf(id3)!, terminal: { startedAt: Date.now(), cursor: "c0", token: "" } });
    sessionManager.restoreFromDisk();
    check(await waitUntil(() => sessionManager.terminalPhaseOf(id3) === undefined), "pid 없는 표시도 복구가 끝난다");
    check(kinds(id3).at(-1) === "notice:terminal_ended" && metaOf(id3)?.terminal === undefined, "복구가 복귀 안내로 닫고 표시를 지운다");
    sessionManager.delete(id3);
  }

  console.log("\n=== 띄우는 중 서버 종료 ===");
  {
    reset();
    const id = await session(true);
    launchDelay = 200;
    const p = rejection(sessionManager.enterTerminal(id, REQ));
    await waitUntil(() => histCalls().length > 0);
    await sessionManager.stopAllTerminals();
    const e = await p;
    check(codeOf(e) === "transitioning", "종료가 시작되면 진입이 멈춘다", String(e));
    check(!slots().has(id) && metaOf(id)?.terminal === undefined, "슬롯과 meta가 정리된다");
    (sessionManager as unknown as { shuttingDownTerminals: boolean }).shuttingDownTerminals = false;
    sessionManager.delete(id);
  }

  console.log("\n=== 서버 종료 ===");
  {
    reset();
    const a = await session(true);
    const b = await session(true);
    await enter(a);
    await enter(b);
    // 전역 상태 스냅샷(toPresence)에도 열려 있는 터미널 단계가 빠지지 않아야 새로고침·재연결 시 터미널 창이 닫히지 않는다.
    const snap = sessionManager.presenceSnapshot();
    const snapA = snap.find((p) => p.id === a);
    check(snapA?.terminal === "running", "전역 상태 초기 스냅샷(presenceSnapshot)에 terminal 필드가 들어 있다", snapA);
    check(sessionManager.isBusy(a) && sessionManager.activeTerminalCount() >= 2, "터미널 실행 중 세션은 isBusy=true, activeTerminalCount에 포함된다");
    // stopping 단계에서는 terminalRunOf가 undefined를 돌려줘 입력·크기 요청을 막는다.
    (slots().get(a) as { phase: string }).phase = "stopping";
    check(sessionManager.terminalRunOf(a) === undefined, "stopping 단계에서는 terminalRunOf가 undefined다");
    (slots().get(a) as { phase: string }).phase = "running";
    const calls = histCalls().length;
    const t0 = Date.now();
    await sessionManager.stopAllTerminals();
    const took = Date.now() - t0;
    check(took < 3000, "모든 터미널이 2.5초 안에 끝난다", took);
    check(allPids.every((p) => !alive(p)), "터미널 프로세스가 사라진다");
    await sleep(150);
    check(histCalls().length === calls, "종료 중에는 기록을 가져오지 않는다");
    check(metaOf(a)?.terminal !== undefined && metaOf(b)?.terminal !== undefined, "meta 표시는 남아 다음 부팅이 가져온다");
    sessionManager.delete(a);
    sessionManager.delete(b);
  }

  check(allPids.length > 0 && allPids.every((p) => !alive(p)), "시험이 띄운 터미널 프로세스가 하나도 남지 않았다", allPids.filter(alive));
} finally {
  unregister();
}
console.log(`\n${fail === 0 ? "✅" : "❌"} terminal_transition: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
