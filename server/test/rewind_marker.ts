/**
 * 되돌린 구간 표시줄에 쓰는 서버 응답 — 모델 호출 0. 임시 데이터 폴더와 임시 SQLite만 쓴다.
 * 바깥 범위 고르기, 되돌리기 응답·caught_up의 숨김 요약, 숨긴 구간 읽기 라우트.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.AETHER_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "aether-rewind-marker-"));

const express = (await import("express")).default;
const { __registerProviderForTest } = await import("../providers/registry");
const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("rewind_marker");
const { streamRouter } = await import("../routes/stream");
const { sessionsRouter } = await import("../routes/sessions");
const { outerRanges } = await import("../sessions/rewind");
const store = await import("../sessions/persistence");
const { config } = await import("../config");
const mock = await import("./support/mockProvider");

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  cond ? pass++ : fail++;
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitUntil(cond: () => boolean, ms = 4000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (cond()) return true;
    await sleep(20);
  }
  return cond();
}

console.log("\n=== outerRanges ===");
check(JSON.stringify(outerRanges([{ after: 4, until: 6 }, { after: 2, until: 9 }])) === JSON.stringify([{ after: 2, until: 9 }]), "품는 두 범위는 바깥 하나만 남는다");
check(JSON.stringify(outerRanges([{ after: 8, until: 9 }, { after: 1, until: 3 }])) === JSON.stringify([{ after: 1, until: 3 }, { after: 8, until: 9 }]), "떨어진 둘은 after 순이다");
check(outerRanges([{ after: 1, until: 3 }, { after: 1, until: 3 }]).length === 1, "같은 범위는 하나가 된다");

const unregister = __registerProviderForTest(mock.mockEntry);
const app = express();
app.use(express.json());
app.use("/api/sessions", streamRouter);
app.use("/api/sessions", sessionsRouter);
const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const cwd = config.projectRootReal ?? config.projectRoot;
type Range = { after: number; until: number; messages: number };
const post = (p: string, body: unknown) => fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function caughtUpInfo(id: string): Promise<{ hiddenRanges?: Range[] }> {
  const abort = new AbortController();
  const res = await fetch(`${base}/api/sessions/${id}/stream?since=0`, { signal: abort.signal });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const m = buf.match(/event: caught_up\ndata: (.*)\n\n/);
    if (m) {
      abort.abort();
      return JSON.parse(m[1]);
    }
  }
  throw new Error("caught_up이 오지 않았다");
}

let sessionId: string | undefined;
try {
  mock.mockState.manualReply = false;
  const live = sessionManager.create({ cwd, provider: mock.MOCK_PROVIDER });
  const id = (sessionId = live.id);
  for (const text of ["첫째", "둘째", "셋째"]) {
    await live.push(text);
    await waitUntil(() => !live.isTurnOpen);
  }
  const users = store.readRecentEvents(id).filter((e) => e.kind === "user_msg");
  check(users.length === 3, "사용자 말 3개", users.length);

  console.log("\n=== 되돌리기 응답 ===");
  const r1 = await post(`/api/sessions/${id}/rewind`, { seq: users[1].seq, restoreFiles: false });
  const body1 = (await r1.json()) as { hiddenRanges?: Range[]; after: number; until: number };
  check(r1.status === 200, "rewind 200", r1.status);
  check(body1.hiddenRanges?.length === 1 && body1.hiddenRanges[0].messages === 2, "응답 hiddenRanges는 말 2개를 센다", body1.hiddenRanges);
  const range = body1.hiddenRanges![0];

  console.log("\n=== caught_up ===");
  const info = await caughtUpInfo(id);
  check(JSON.stringify(info.hiddenRanges) === JSON.stringify(body1.hiddenRanges), "caught_up에 같은 요약이 실린다", info);

  console.log("\n=== hidden-events ===");
  const he = await fetch(`${base}/api/sessions/${id}/hidden-events?after=${range.after}&until=${range.until}`);
  const heBody = (await he.json()) as { events: { seq: number; kind: string; text?: string }[]; truncated: boolean };
  check(he.status === 200 && heBody.truncated === false, "200, 잘리지 않음", he.status);
  check(heBody.events.length > 0 && heBody.events.every((e) => e.seq > range.after && e.seq <= range.until), "그 구간 번호뿐이다");
  check(heBody.events.some((e) => e.kind === "user_msg" && e.text === "둘째"), "되돌린 user_msg를 포함한다");
  const bad = await fetch(`${base}/api/sessions/${id}/hidden-events?after=0&until=${range.after}`);
  check(bad.status === 400, "숨기지 않은 구간은 400", bad.status);
  const nan = await fetch(`${base}/api/sessions/${id}/hidden-events?after=x&until=3`);
  check(nan.status === 400, "정수가 아니면 400", nan.status);
  const none = await fetch(`${base}/api/sessions/00000000-0000-4000-8000-000000000000/hidden-events?after=0&until=3`);
  check(none.status === 404, "없는 세션은 404", none.status);

  console.log("\n=== readHiddenEvents 잘림 ===");
  const cut = store.readHiddenEvents(id, range.after, range.until, 2);
  check(cut.truncated === true && cut.events.length === 2 && cut.events[0].seq === heBody.events[0].seq, "한도 2면 앞 2개만, truncated", cut.events.length);

  console.log("\n=== 첫째까지 되돌리면 바깥 범위 하나 ===");
  const r2 = await post(`/api/sessions/${id}/rewind`, { seq: users[0].seq, restoreFiles: false });
  const body2 = (await r2.json()) as { hiddenRanges?: Range[] };
  check(body2.hiddenRanges?.length === 1 && body2.hiddenRanges[0].messages === 3, "바깥 범위 하나, 품은 말까지 3개", body2.hiddenRanges);
} finally {
  server.close();
  if (sessionId) sessionManager.delete(sessionId);
  unregister();
  fs.rmSync(config.dataDir, { recursive: true, force: true });
}

console.log(`\n${fail === 0 ? "✅" : "❌"} rewind_marker: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
