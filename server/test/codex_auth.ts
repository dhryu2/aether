/**
 * Codex 인증 상태 조회 계약 테스트 — 모델 호출 0, 사용량 0.
 *
 * 가짜 app-server를 진짜 codex 실행 파일인 척 띄워 반증한다.
 *
 *   ① **세션이 하나도 없어도 상태를 물어볼 수 있다.** 이게 인증 전용 프로세스를 따로 두는 이유다 —
 *      Codex는 세션마다 프로세스를 띄우는 구조라, 세션이 없으면 물어볼 상대가 없다.
 *   ② 상태 조회를 매번 새로 하지 않는다(프로세스 남발 방지).
 *   ③ 놀고 있으면 프로세스가 내려가고, 죽어도 다음 요청에서 다시 뜬다.
 *   ④ 답을 기다리는 요청이 있으면 놀기 상한이 지나도 내려가지 않는다.
 *   ⑤ 일부러 내린 뒤에도 다음 요청이 새 프로세스를 띄운다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// config를 import하기 전에 환경을 고정한다(설정은 import 시점에 한 번 읽힌다).
process.env.AETHER_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "aether-codexauth-"));
// 놀 때 내려가는 시간을 최소값으로 낮춘다 — 안 낮추면 이 검사 하나에 60초가 든다.
process.env.AETHER_CODEX_CONTROL_IDLE_MS = "1000";
process.env.AETHER_CODEX_SHUTDOWN_GRACE_MS = "500";

const { makeFakeCodexBin } = await import("./support/fakeAppServer");
const fake = makeFakeCodexBin();
process.env.AETHER_CODEX_BIN = fake.bin;

const { codexAuth, __resetCodexAuthForTest } = await import("../providers/codex/auth");
const { controlAlive, controlRequest, disposeControl } = await import("../codex/control");

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  cond ? pass++ : fail++;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** 조건이 참이 될 때까지 짧게 폴링(프로세스 간 통신이라 고정 대기보다 안정적). */
async function until(cond: () => boolean | Promise<boolean>, ms = 5000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await cond()) return true;
    await sleep(10);
  }
  return false;
}

// ────────────────────────────────────────────────────────────────────────────
// ① 세션 0개 상태의 상태 조회 + 기억해 두기
// ────────────────────────────────────────────────────────────────────────────

check(!controlAlive(), "① 물어보기 전에는 인증 프로세스가 떠 있지 않다(미리 띄우지 않는다)");

const st1 = await codexAuth.status();
check(st1.loggedIn === true && st1.email === "fake@example.invalid" && st1.subscriptionType === "plus", "① 세션이 하나도 없어도 계정 상태를 읽는다", st1);
check(controlAlive(), "① 물어본 뒤에는 인증 프로세스가 떠 있다");

const before = ((await controlRequest<{ calls: { method: string }[] }>("test/calls")).calls ?? []).filter((c) => c.method === "account/read").length;
await codexAuth.status();
const after = ((await controlRequest<{ calls: { method: string }[] }>("test/calls")).calls ?? []).filter((c) => c.method === "account/read").length;
check(after === before, "① 곧바로 다시 물으면 기억해 둔 답을 준다(조회 한 번이 프로세스를 띄우므로)", { before, after });

// ────────────────────────────────────────────────────────────────────────────
// ③ 놀면 내려가고, 죽어도 다음 요청에서 다시 뜬다
// ────────────────────────────────────────────────────────────────────────────

check(await until(() => !controlAlive(), 4000), "③ 놀기 상한이 지나면 인증 프로세스가 스스로 내려간다");

__resetCodexAuthForTest();
await codexAuth.status(); // 프로세스를 띄운다
void controlRequest("test/crash", { code: 9 }).catch(() => {});
check(await until(() => !controlAlive(), 5000), "③ 프로세스가 죽으면 떠 있지 않다고 답한다");
__resetCodexAuthForTest();
const revived = await codexAuth.status();
check(revived.loggedIn === true, "③ 죽은 뒤 다음 요청에서 다시 뜬다", revived);

// ④ 한 요청이 끝났다고 해서, 아직 답을 기다리는 다른 요청 밑에서 프로세스를 치우면 안 된다.
//   놀기 상한은 1초인데 느린 요청은 3초 걸린다 — 답을 기다리는 요청을 안 세면 그 사이에 프로세스가 사라진다.
__resetCodexAuthForTest();
await codexAuth.status(); // 프로세스를 미리 띄워 둔다(스폰 시간이 판정에 안 섞이게)
// 실패를 **만들어지는 즉시** 붙잡는다. 나중에 붙이면 그 사이에 온 거부가 처리되지 않은 채로 터져
//   테스트 러너가 결과도 못 내고 죽는다(고장을 ❌로 보고하지 못하면 게이트로서 쓸모가 없다).
let slowFailed = "";
const slow = controlRequest("test/slow", { ms: 3000 }, 20_000).catch((e) => {
  slowFailed = String((e as Error)?.message ?? e);
});
await sleep(50);
await controlRequest("test/echo"); // 먼저 끝나는 요청 — 여기서 "이제 논다"고 판단하던 자리
await sleep(1500); // 놀기 상한(1000ms)을 넘긴다
check(controlAlive(), "④ 아직 답을 기다리는 요청이 있으면 프로세스가 안 내려간다");
await slow;
check(slowFailed === "", "④ 그래서 그 요청도 정상적으로 끝난다", slowFailed.slice(0, 80));

// ⑤ 일부러 내린 뒤에도 다음 요청이 새 프로세스를 띄운다.
__resetCodexAuthForTest();
await codexAuth.status();
disposeControl();
check(await until(() => !controlAlive(), 5000), "⑤ 일부러 내린 프로세스가 실제로 내려갔다");
await sleep(400); // 뒤늦은 종료 소식이 도착할 시간
__resetCodexAuthForTest(); // 기억해 둔 답이 아니라 새 조회를 보려고
const again = await codexAuth.status();
check(again.loggedIn === true && controlAlive(), "⑤ 그 뒤 다음 요청이 새 프로세스를 띄운다", again);

// ── 정리 ──
codexAuth.dispose?.();
await until(() => !controlAlive());
disposeControl();
fs.rmSync(fake.dir, { recursive: true, force: true });

console.log(`\n${fail === 0 ? "✅" : "❌"} codex_auth: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
