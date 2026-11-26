/**
 * 정규화가 던져 죽은 세션의 실행기가 정리되는지 — 가짜 provider만 쓴다(모델 호출 0).
 * 운영 데이터는 건드리지 않는다: 임시 데이터 폴더.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-crashdispose-data-")));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-crashdispose-root-")));
process.env.AETHER_DATA_DIR = DATA;
process.env.AETHER_PROJECT_ROOT = ROOT;

const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("session_crash_dispose"); // 임시 SQLite 일기
const { config } = await import("../config");
const mock = await import("./support/mockProvider");
const { __registerProviderForTest } = await import("../providers/registry");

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

const unregister = __registerProviderForTest(mock.mockEntry);
const cwd = config.projectRootReal ?? config.projectRoot;
const originalNormalize = mock.mockCodec.normalize;
mock.mockCodec.normalize = (ev) => {
  const body = (ev as unknown as { msg?: { t?: string; text?: string } }).msg;
  if (body?.t === "say" && body.text === "BOOM") throw new Error("정규화 실패");
  return originalNormalize(ev);
};

console.log("\n=== 죽은 세션의 실행기 ===");
try {
  const live = sessionManager.create({ cwd, provider: mock.MOCK_PROVIDER });
  const before = mock.mockState.disposeCalls;
  live.push("BOOM");
  check(await waitUntil(() => live.isEnded), "정규화 예외로 세션이 끝난다");
  check(await waitUntil(() => mock.mockState.disposeCalls === before + 1), "죽은 세션의 실행기가 정리된다", mock.mockState.disposeCalls - before);
  const again = await sessionManager.getOrResume(live.id);
  check(again !== live, "죽은 세션은 새 객체로 다시 열린다");
  const afterResume = mock.mockState.disposeCalls;
  sessionManager.delete(live.id);
  await sleep(100);
  check(mock.mockState.disposeCalls === afterResume + 1, "다시 연 세션의 삭제는 새 실행기만 정리한다(옛 실행기는 두 번 세지 않는다)", mock.mockState.disposeCalls - afterResume);
} finally {
  mock.mockCodec.normalize = originalNormalize;
  unregister();
}

console.log(`\n${fail === 0 ? "✅" : "❌"} session_crash_dispose: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
