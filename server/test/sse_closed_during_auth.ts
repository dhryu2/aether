/**
 * 인증을 기다리는 사이 끊긴 실시간 연결이 구독과 타이머를 남기지 않는지 — 가짜 provider만 쓴다(모델 호출 0).
 * 운영 데이터는 건드리지 않는다: 임시 데이터 폴더.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-sseauth-data-")));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-sseauth-root-")));
process.env.AETHER_DATA_DIR = DATA;
process.env.AETHER_PROJECT_ROOT = ROOT;

const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("sse_closed_during_auth"); // 임시 SQLite 일기
const { config } = await import("../config");
const mock = await import("./support/mockProvider");
const { __registerProviderForTest } = await import("../providers/registry");
const express = (await import("express")).default;
const { presenceRouter } = await import("../routes/presence");
const { notifyRouter } = await import("../routes/notify");
const { streamRouter } = await import("../routes/stream");

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  cond ? pass++ : fail++;
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const unregister = __registerProviderForTest(mock.mockEntry);
const live = sessionManager.create({ cwd: config.projectRootReal ?? config.projectRoot, provider: mock.MOCK_PROVIDER });

// 인증 미들웨어처럼 비동기로 늦추는 앞단. delayMs가 0이면 바로 통과한다.
let delayMs = 80;
const app = express();
app.use((_req, _res, next) => {
  if (delayMs === 0) return next();
  setTimeout(next, delayMs);
});
app.use("/api/presence", presenceRouter);
app.use("/api/notify", notifyRouter);
app.use("/api/sessions", streamRouter);
const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
const port = (server.address() as { port: number }).port;

const timers = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
const presenceSubs = () => (sessionManager as unknown as { presenceSubs: Set<unknown> }).presenceSubs.size;

/** 연결을 열고 destroyAfterMs 뒤 끊은 다음 정리 시간을 준다. */
async function connectAndDrop(urlPath: string, destroyAfterMs: number): Promise<void> {
  const req = http.get({ host: "127.0.0.1", port, path: urlPath });
  req.on("error", () => undefined);
  req.on("response", (res) => res.on("error", () => undefined));
  await sleep(destroyAfterMs);
  req.destroy();
  await sleep(250);
}

const paths = ["/api/presence/stream", "/api/notify/stream", `/api/sessions/${live.id}/stream`];

try {
  console.log("\n=== 인증 대기 중 끊김 ===");
  for (const p of paths) {
    const subsBefore = presenceSubs();
    const timersBefore = timers();
    await connectAndDrop(p, 20);
    check(presenceSubs() === subsBefore, `${p}: 구독이 남지 않는다`, presenceSubs() - subsBefore);
    check(!sessionManager.hasViewer(live.id), `${p}: 보는 사람으로 남지 않는다`);
    check(timers() <= timersBefore, `${p}: 타이머가 남지 않는다`, timers() - timersBefore);
  }

  console.log("\n=== 대조: 인증 뒤 끊김 ===");
  delayMs = 0;
  for (const p of paths) {
    const subsBefore = presenceSubs();
    const timersBefore = timers();
    await connectAndDrop(p, 100);
    check(presenceSubs() === subsBefore, `${p}: 연결을 닫으면 구독이 정리된다`, presenceSubs() - subsBefore);
    check(!sessionManager.hasViewer(live.id), `${p}: 연결을 닫으면 보는 사람도 정리된다`);
    check(timers() <= timersBefore, `${p}: 연결을 닫으면 타이머가 정리된다`, timers() - timersBefore);
  }
} finally {
  sessionManager.delete(live.id);
  unregister();
  server.close();
}

console.log(`\n${fail === 0 ? "✅" : "❌"} sse_closed_during_auth: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
