/**
 * 터미널 뷰 HTTP 경로 — 진입·복귀·입력·크기·ack·출력 스트림·상태 변경 가드·인증.
 * 가짜 provider와 가짜 TUI(실제 PTY)만 쓴다. 모델 호출 0, 운영 데이터 없음(임시 폴더, 임의 포트).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-terminal-routes-data-")));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-terminal-routes-root-")));
process.env.AETHER_DATA_DIR = DATA;
process.env.AETHER_AUTH_MODE = "off"; // 셸에서 물려받은 password 모드면 고위험 경로가 재확인을 요구한다
process.env.AETHER_PROJECT_ROOT = ROOT;

const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("terminal_routes");
const mock = await import("./support/mockProvider");
const { __registerProviderForTest } = await import("../providers/registry");
const { createAuthMiddleware } = await import("../middleware/auth");
const { terminalRouter } = await import("../routes/terminal");
const { streamRouter } = await import("../routes/stream");
const { sessionsRouter } = await import("../routes/sessions");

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
const allPids: number[] = [];
const MIN = 60_000;

const unregister = __registerProviderForTest(mock.mockEntry);

// 실제 서버처럼 인증 → 터미널 라우터 → 스트림 → 세션 라우터 순서로 붙인다.
const app = express();
app.post("/api/sessions/:id/terminal/input", express.json({ limit: "512kb" })); // index.ts와 같은 방식
app.use(express.json({ limit: "256kb" }));
// "revokable" 자격은 revoked가 켜지면 더는 유효하지 않다(기기 자격 취소를 흉내 낸다).
let revoked = false;
app.use("/api/sessions", createAuthMiddleware({
  authenticate: async (req: express.Request) => {
    const a = req.get("authorization");
    if (a === "devA" || a === "devB") return { login: "test", via: "off", tokenId: a };
    if (a === "ok") return { login: "test", via: "off" };
    if (a === "revokable") return { login: "test", via: "off", stillValid: async () => !revoked };
    return null;
  },
} as never));
app.use("/api/sessions", terminalRouter);
app.use("/api/sessions", streamRouter);
app.use("/api/sessions", sessionsRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.on("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/sessions`;

const CID = "client-aaaa-01";
const CID2 = "client-bbbb-02";
async function call(method: string, p: string, body?: unknown, auth = "ok") {
  const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", authorization: auth }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : undefined };
}
const enterReq = (id: string, extra: object = {}) => call("POST", `/${id}/terminal`, { clientId: CID, cols: 80, rows: 24, ...extra });
async function sleepingSession() {
  const live = sessionManager.create({ cwd: ROOT, provider: mock.MOCK_PROVIDER });
  await live.push("첫 질문");
  await waitUntil(() => !live.isTurnOpen);
  await sessionManager.sweepIdle(Date.now() + 31 * MIN);
  await sessionManager.settledSleep(live.id);
  return live.id;
}
const track = (id: string) => {
  const pid = sessionManager.terminalRunOf(id)?.pid;
  if (pid) allPids.push(pid);
};

/** 출력 스트림을 열어 JSON 메시지와 주석 줄을 모은다. */
async function openStream(id: string, clientId = CID, auth = "ok") {
  const ac = new AbortController();
  const r = await fetch(`${base}/${id}/terminal/stream?clientId=${clientId}`, { headers: { authorization: auth }, signal: ac.signal });
  const msgs: { t: string; data?: string; cols?: number; rows?: number; owner?: string }[] = [];
  let comments = 0;
  let ended = false;
  if (r.status === 200) {
    void (async () => {
      const dec = new TextDecoder();
      let buf = "";
      try {
        for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
          buf += dec.decode(chunk, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const frame = buf.slice(0, i);
            buf = buf.slice(i + 2);
            if (frame.startsWith("data: ")) msgs.push(JSON.parse(frame.slice(6)));
            else if (frame.startsWith(":")) comments++;
          }
        }
      } catch {
        /* 중단 */
      }
      ended = true;
    })();
  }
  return { status: r.status, headers: r.headers, msgs, comments: () => comments, ended: () => ended, abort: () => ac.abort() };
}

try {
  console.log("\n=== 진입 ===");
  {
    const id = await sleepingSession();
    check((await enterReq("nope-session")).status === 404, "없는 세션은 404");
    const broken = await sleepingSession();
    (sessionManager as unknown as { disk: Map<string, { status: string }> }).disk.get(broken)!.status = "corrupted";
    check((await enterReq(broken)).status === 404 && sessionManager.terminalPhaseOf(broken) === undefined, "손상된 세션은 404이고 슬롯을 잡지 않는다");
    check((await enterReq(id, { clientId: "x" })).status === 400, "clientId 형식이 틀리면 400");
    check((await enterReq(id, { cols: 5 })).status === 400 && (await enterReq(id, { rows: 999 })).status === 400, "크기가 범위 밖이면 400");
    // 사유별 상태 코드
    mock.mockState.terminalHistory.push(new Error("읽기 실패"));
    const hist = await enterReq(id);
    check(hist.status === 502 && hist.json?.code === "history_unavailable" && typeof hist.json?.error === "string", "기록을 못 읽으면 502 history_unavailable", hist);
    const term = mock.mockServices.terminal;
    const orig = term.launch.bind(term);
    term.launch = async () => {
      throw new Error("boom");
    };
    const lf = await enterReq(id);
    term.launch = orig;
    check(lf.status === 502 && lf.json?.code === "launch_failed", "시작 실패는 502 launch_failed", lf);
    sessionManager.updateDiskMeta(id, { archivedAt: Date.now() });
    const arch = await enterReq(id);
    check(arch.status === 409 && arch.json?.code === "archived", "보관된 세션은 409 archived", arch);
    sessionManager.updateDiskMeta(id, { archivedAt: undefined });
    const ok = await enterReq(id);
    track(id);
    check(ok.status === 200 && ok.json?.ok === true && ok.json?.already === undefined, "진입 200", ok);
    const again = await enterReq(id);
    check(again.status === 200 && again.json?.already === true, "다시 진입하면 already", again);
    await call("DELETE", `/${id}/terminal`);
    sessionManager.delete(id);
  }

  console.log("\n=== 상태 변경 가드 ===");
  {
    const id = await sleepingSession();
    check((await enterReq(id)).status === 200, "진입");
    track(id);
    const posts = ["message", "wake", "rewind", "interrupt", "background-tasks/t1/stop", "model", "effort", "permissions", "commands", "permission", "question", "plan", "workspace/apply", "workspace/discard", "archive", "handoff", "auto-resume"];
    const bad: string[] = [];
    for (const p of posts) {
      const r = await call("POST", `/${id}/${p}`, {});
      if (r.status !== 409 || r.json?.code !== "terminal_active") bad.push(`${p}:${r.status}`);
    }
    const put = await call("PUT", `/${id}/auto-resume`, { text: "x" });
    if (put.status !== 409 || put.json?.code !== "terminal_active") bad.push(`PUT auto-resume:${put.status}`);
    check(bad.length === 0, "가드 경로 18개가 모두 409 terminal_active", bad);
    check((await call("POST", `/${id}/name`, { name: "새 이름" })).status === 200, "이름 바꾸기는 통과");
    check((await call("DELETE", `/${id}/auto-resume`)).status === 200, "자동 재개 취소는 통과");
    const ev = await call("GET", `/${id}/events?before=999999`);
    check(ev.status === 200, "GET 경로는 통과", ev.status);
    const list = await call("GET", "/");
    const room = ((list.json?.rooms as { sourceSessionId: string; terminal?: string; asleep: boolean }[]) ?? []).find((r) => r.sourceSessionId === id);
    check(room?.terminal === "running" && room.asleep === false, "목록에 terminal이 실리고 asleep이 아니다", room);
    await call("DELETE", `/${id}/terminal`);
    const after = await call("POST", `/${id}/archive`, {});
    check(after.status !== 409 || after.json?.code !== "terminal_active", "복귀 뒤에는 가드가 풀린다", after);
    sessionManager.delete(id);
  }

  console.log("\n=== 입력 ===");
  {
    const id = await sleepingSession();
    check((await call("POST", `/${id}/terminal/input`, { clientId: CID, seq: 1, data: "a", claim: true })).json?.code === "terminal_inactive", "터미널이 없으면 409 terminal_inactive");
    await enterReq(id);
    track(id);
    const send = (seq: number, data = "x", clientId = CID) => call("POST", `/${id}/terminal/input`, { clientId, seq, data, claim: false });
    check((await send(1)).status === 204, "첫 입력 204");
    check((await send(1)).status === 204, "같은 순번을 다시 보내도 204(무시)");
    const gap = await send(5);
    check(gap.status === 409 && gap.json?.code === "input_gap" && gap.json?.expected === 2, "순번이 건너뛰면 409 input_gap과 expected", gap);
    check((await send(2, "y".repeat(64 * 1024 + 1))).status === 413, "64K 초과는 413");
    check((await send(2, "z".repeat(64 * 1024))).status === 204, "64K 정확히는 허용");
    check((await send(3, "\x01".repeat(64 * 1024))).status === 204, "제어 문자 64K(JSON 약 384KB)도 허용");
    check((await call("POST", `/${id}/terminal/input`, { clientId: CID, seq: 0, data: "a" })).status === 400, "순번이 1 미만이면 400");
    await call("DELETE", `/${id}/terminal`);
    sessionManager.delete(id);
  }

  console.log("\n=== 출력 스트림 ===");
  {
    const id = await sleepingSession();
    check((await openStream(id)).status === 409, "터미널이 없으면 스트림은 409");
    await enterReq(id);
    track(id);
    check((await openStream(id, "x")).status === 400, "clientId 형식이 틀리면 400");
    const s = await openStream(id);
    check(s.status === 200 && String(s.headers.get("content-type")).startsWith("text/event-stream"), "스트림 헤더");
    check(await waitUntil(() => s.msgs.length > 0), "메시지가 온다");
    check(s.msgs[0]?.t === "snapshot" && s.msgs[0].cols === 80 && s.msgs[0].rows === 24, "첫 메시지는 snapshot과 크기", s.msgs[0]);
    await call("POST", `/${id}/terminal/input`, { clientId: CID, seq: 1, data: "hello-route\r", claim: true });
    check(await waitUntil(() => s.msgs.some((m) => m.t === "out" && m.data?.includes("hello-route"))), "입력의 출력이 out으로 온다");
    const rv = await openStream(id, CID2, "revokable");
    await waitUntil(() => rv.msgs.length > 0);
    revoked = true;
    check(await waitUntil(() => s.comments() >= 1, 17_000), "15초 안에 하트비트 주석이 온다");
    check(await waitUntil(() => rv.ended(), 3000), "기기 자격이 취소되면 다음 하트비트에서 스트림이 끊긴다");
    revoked = false;
    await call("DELETE", `/${id}/terminal`);
    check(await waitUntil(() => s.ended()), "복귀하면 스트림이 끝난다");
    check(s.msgs.some((m) => m.t === "exit"), "끝나기 전에 exit를 받는다");
    s.abort();
    sessionManager.delete(id);
  }

  console.log("\n=== ack·크기 ===");
  {
    const id = await sleepingSession();
    await enterReq(id);
    track(id);
    const s = await openStream(id);
    await waitUntil(() => s.msgs.length > 0);
    check((await call("POST", `/${id}/terminal/ack`, { clientId: CID, chars: 10 })).status === 204, "ack 204");
    check((await call("POST", `/${id}/terminal/ack`, { clientId: CID, chars: -1 })).status === 400 && (await call("POST", `/${id}/terminal/ack`, { clientId: CID, chars: 1.5 })).status === 400, "ack가 음수·소수면 400");
    check((await call("POST", `/${id}/terminal/resize`, { clientId: CID2, cols: 100, rows: 30 })).status === 204, "resize 204");
    check(await waitUntil(() => s.msgs.some((m) => m.t === "size" && m.cols === 100 && m.rows === 30 && m.owner === CID2)), "크기와 주인이 화면에 알려진다");
    check((await call("POST", `/${id}/terminal/resize`, { clientId: CID2, cols: 10, rows: 30 })).status === 400, "범위 밖 크기는 400");
    s.abort();
    await call("DELETE", `/${id}/terminal`);
    sessionManager.delete(id);
  }

  console.log("\n=== 참여 기기 ===");
  {
    const id = await sleepingSession();
    check((await call("POST", `/${id}/terminal`, { clientId: CID, cols: 80, rows: 24 }, "devA")).status === 200, "기기 A가 연다");
    track(id);
    const inp = (auth: string, seq = 1) => call("POST", `/${id}/terminal/input`, { clientId: CID2, seq, data: "a", claim: false }, auth);
    const denied = await inp("devB");
    check(denied.status === 403 && denied.json?.code === "not_participant", "참여하지 않은 기기 B의 입력은 403 not_participant", denied);
    check((await call("POST", `/${id}/terminal/resize`, { clientId: CID2, cols: 90, rows: 30 }, "devB")).status === 403, "기기 B의 크기 변경은 403");
    check((await openStream(id, CID2, "devB")).status === 403, "기기 B의 출력 스트림은 403");
    check((await inp("devA")).status === 204, "참여한 기기 A의 입력은 204");
    check((await call("POST", `/${id}/terminal`, { clientId: CID2, cols: 80, rows: 24 }, "devB")).json?.already === true, "기기 B가 다시 열면 참여한다");
    check((await inp("devB", 2)).status === 204, "참여 뒤 기기 B의 입력은 204");
    check((await inp("ok", 3)).status === 204, "기기 식별자가 없는 인증은 기존대로 허용");
    await call("DELETE", `/${id}/terminal`);
    sessionManager.delete(id);
  }

  console.log("\n=== 복귀 ===");
  {
    const id = await sleepingSession();
    check((await call("DELETE", `/${id}/terminal`)).json?.code === "terminal_inactive", "열려 있지 않으면 409 terminal_inactive");
    mock.mockState.terminalHistory.push({ events: [{ kind: "user_msg", text: "이전 대화" }], cursor: "c1" });
    mock.mockState.terminalHistory.push({ events: [{ kind: "user_msg", text: "터미널에서 한 말" }], cursor: "c2" });
    await enterReq(id);
    track(id);
    const r = await call("DELETE", `/${id}/terminal`);
    check(r.status === 200 && r.json?.ok === true && r.json?.imported === 1, "복귀 응답에 가져온 개수가 실린다", r);
    sessionManager.delete(id);
  }

  console.log("\n=== 인증 ===");
  {
    const id = await sleepingSession();
    const bad: string[] = [];
    for (const [m, p] of [["POST", "/terminal"], ["DELETE", "/terminal"], ["POST", "/terminal/input"], ["POST", "/terminal/resize"], ["POST", "/terminal/ack"], ["GET", `/terminal/stream?clientId=${CID}`], ["POST", "/message"]] as const) {
      const r = await call(m, `/${id}${p}`, m === "POST" ? { clientId: CID, cols: 80, rows: 24, seq: 1, data: "a", chars: 1 } : undefined, "");
      if (r.status !== 401) bad.push(`${m} ${p}:${r.status}`);
    }
    check(bad.length === 0, "인증 없는 요청은 전부 401", bad);
    check(sessionManager.terminalPhaseOf(id) === undefined, "거부된 요청은 터미널을 열지 않는다");
    sessionManager.delete(id);
  }

  await sleep(200);
  check(allPids.length > 0 && allPids.every((p) => !alive(p)), "시험이 띄운 터미널 프로세스가 하나도 남지 않았다", allPids.filter(alive));
} finally {
  await sessionManager.stopAllTerminals();
  unregister();
  server.closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
}
console.log(`\n${fail === 0 ? "✅" : "❌"} terminal_routes: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
