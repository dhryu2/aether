/**
 * Antigravity 인증(로그인 상태 조회·PTY 로그인)과 사용량 변환 검증 — 가짜 agy, 모델 호출 0.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.AETHER_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "aether-agyauth-"));
const CALLS_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "aether-agyauth-calls-")), "calls.jsonl");
process.env.FAKE_AGY_CALLS_FILE = CALLS_FILE;

const { makeFakeAntigravityBin } = await import("./support/fakeAntigravityStdio");
const fake = makeFakeAntigravityBin();
process.env.AETHER_ANTIGRAVITY_BIN = fake.bin;

const { antigravityAuth, __resetAntigravityAuthForTest, __setAntigravityCodeWaitForTest, parseLoginUrl } = await import("../providers/antigravity/auth");
const { antigravityServices } = await import("../providers/antigravity/services");
const { usageFromAntigravity, readAntigravityAccountUsage } = await import("../providers/antigravity/usage");
const { parseAntigravityModelsOutput } = await import("../providers/antigravity/models");

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 400)}`}`);
  cond ? pass++ : fail++;
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
type Call = { method: string; params: Record<string, unknown> };
const calls = (): Call[] => {
  try {
    return fs.readFileSync(CALLS_FILE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call);
  } catch {
    return [];
  }
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function main() {
  // ── 로그인 상태: agy models ──
  for (const [mode, expect] of [["ok", true], ["empty", false], ["auth", false]] as const) {
    process.env.FAKE_AGY_MODELS = mode;
    __resetAntigravityAuthForTest();
    const s = await antigravityAuth.status();
    check(s.loggedIn === expect, `상태: models ${mode} → loggedIn ${expect}`, s);
  }
  process.env.FAKE_AGY_MODELS = "net";
  __resetAntigravityAuthForTest();
  check(await antigravityAuth.status().then(() => false, () => true), "상태: 인증 문구가 아닌 실패(네트워크)는 로그아웃으로 단정하지 않고 던진다");
  const avail = await antigravityServices.availability();
  check(!avail.available && avail.reason === "check_failed", "가용성: 그 던짐은 check_failed다", avail);
  process.env.FAKE_AGY_MODELS = "auth";
  __resetAntigravityAuthForTest();
  const out = await antigravityServices.availability();
  check(!out.available && out.reason === "logged_out", "가용성: 인증 문구면 logged_out이다", out);
  process.env.FAKE_AGY_MODELS = "ok";
  __resetAntigravityAuthForTest();
  check((await antigravityServices.availability()).available === true, "가용성: 로그인되어 있으면 쓸 수 있다");
  const before = calls().filter((c) => c.method === "__models").length;
  await antigravityAuth.status();
  await antigravityAuth.status();
  check(calls().filter((c) => c.method === "__models").length === before, "상태는 60초 캐시된다(자식을 다시 띄우지 않는다)");
  check(antigravityServices.credentials === undefined && typeof antigravityServices.auth?.submitCode === "function", "인증 방식 선택은 없고 코드 제출 로그인이다");

  // ── PTY 로그인 ──
  __resetAntigravityAuthForTest();
  const start = await antigravityAuth.start();
  check(start.mode === "submitCode" && start.url.startsWith("https://accounts.google.com/o/oauth2/v2/auth?") && start.url.includes("state=abc"), "로그인: 주소가 잘리지 않고 submitCode 방식으로 온다", start);
  const login = calls().find((c) => c.method === "__login")!;
  check(!!login.params.sshConnection && !!login.params.sshTty, "로그인: SSH 환경 표지를 넣어 브라우저를 띄우지 않게 한다", login.params);
  check(JSON.stringify(login.params.argv) === '["acp","--login"]', "로그인: agy acp --login이다", login.params.argv);
  check((await antigravityAuth.poll(start.loginId)).status === "pending", "로그인: 진행 중이면 pending");
  const bad = await antigravityAuth.submitCode!(start.loginId, "a\nb");
  check(bad.status === "invalid_code" && !calls().some((c) => c.method === "__login_code"), "로그인: 줄바꿈 섞인 코드는 보내지 않고 거부한다", bad);
  const re = await antigravityAuth.submitCode!(start.loginId, "REPROMPT");
  check(re.status === "invalid_code" && (await antigravityAuth.poll(start.loginId)).status === "pending", "로그인: 다시 물으면 invalid_code이고 같은 로그인에서 재시도한다", re);
  const ok = await antigravityAuth.submitCode!(start.loginId, "GOOD");
  check(ok.status === "success", "로그인: 코드가 받아들여지면 success", ok);
  check((await antigravityAuth.poll(start.loginId)).status === "success", "로그인: poll도 success");
  check(await antigravityAuth.submitCode!(start.loginId, "GOOD").then(() => false, () => true), "로그인: 끝난 로그인에 코드를 또 보내면 거부한다");
  check(!JSON.stringify(calls()).includes("GOOD"), "로그인: 코드 값은 어디에도 남지 않는다(길이만 기록)");

  const s2 = await antigravityAuth.start();
  const failed = await antigravityAuth.submitCode!(s2.loginId, "WRONG");
  check(failed.status === "error" && (await antigravityAuth.poll(s2.loginId)).status === "error", "로그인: 프로세스가 실패로 끝나면 error다", failed);

  const s3 = await antigravityAuth.start();
  const pid = calls().filter((c) => c.method === "__login").at(-1)!.params.pid as number;
  antigravityAuth.cancel(s3.loginId);
  check((await antigravityAuth.poll(s3.loginId)).status === "error", "로그인: 취소하면 poll이 error다");
  await sleep(300);
  check(!alive(pid), "로그인: 취소하면 PTY 자식이 남지 않는다");
  const s4 = await antigravityAuth.start();
  const pid4 = calls().filter((c) => c.method === "__login").at(-1)!.params.pid as number;
  antigravityAuth.disposeAll();
  await sleep(300);
  check(!alive(pid4) && (await antigravityAuth.poll(s4.loginId)).status === "error", "로그인: disposeAll이 진행 중 로그인을 정리한다");
  check((await antigravityAuth.poll("nope")).status === "error", "로그인: 모르는 loginId는 error다");
  const G = "https://accounts.google.com/o/oauth2/v2/auth?client_id=a&state=b";
  check(parseLoginUrl(`\x1b[1mOpen\x1b[0m\r\n  ${G}\r\nThen paste`) === G, "주소 파서는 색 제어문자와 줄 끝을 걷어낸다");
  check(parseLoginUrl(`Open ${G.slice(0, 50)}`) === null && parseLoginUrl(`Open ${G.slice(0, 50)}${G.slice(50)}\r\n`) === G, "주소 파서: 줄바꿈이 오기 전의 앞조각은 주소로 내지 않고, 나머지가 오면 온전한 주소를 낸다");
  check(parseLoginUrl("Open https://evil.example.invalid/o/oauth2/auth?x=1\r\n") === null && parseLoginUrl("Open https://accounts.google.com.evil.invalid/o/oauth2/auth\r\n") === null && parseLoginUrl("Open https://accounts.google.com/other/path\r\n") === null, "주소 파서: Google 인증(oauth) 주소가 아니면 받지 않는다");

  // 코드를 보낸 뒤 교환이 느려 기다림이 끝나도, 틀렸다고 단정하지 않고 늦은 정상 종료는 성공으로 끝난다.
  __setAntigravityCodeWaitForTest(300);
  process.env.FAKE_AGY_MODELS = "ok";
  const sl = await antigravityAuth.start();
  const slow = await antigravityAuth.submitCode!(sl.loginId, "LATE");
  check(slow.status === "invalid_code" && !slow.message.includes("받아들이지 않았") && (await antigravityAuth.poll(sl.loginId)).status === "pending", "로그인: 기다림이 끝나도 처리 중이면 틀렸다고 단정하지 않는 안내고 poll은 pending이다", slow);
  let lateDone = false;
  for (let i = 0; i < 60 && !lateDone; i++) {
    await sleep(100);
    lateDone = (await antigravityAuth.poll(sl.loginId)).status === "success";
  }
  check(lateDone, "로그인: 늦게 정상 종료하면 poll이 성공으로 끝난다");
  __setAntigravityCodeWaitForTest(30_000);

  // 출력이 한 글자도 없이 성공한 models는 로그아웃의 증거가 아니다. 던지고 캐시하지 않는다.
  process.env.FAKE_AGY_MODELS = "silent";
  __resetAntigravityAuthForTest();
  check(await antigravityAuth.status().then(() => false, () => true), "상태: 출력 없이 성공한 models는 logged_out으로 단정하지 않고 던진다");
  process.env.FAKE_AGY_MODELS = "ok";
  check((await antigravityAuth.status()).loggedIn === true, "상태: 그 던짐은 캐시되지 않아 다음 조회가 바로 다시 읽는다");
  process.env.FAKE_AGY_MODELS = "split";
  const splitModels = await antigravityServices.listBackgroundModels();
  check(splitModels[0]?.displayName === "한글 모델", "모델 목록: 출력 청크 사이에서 쪼개진 한글도 깨지지 않는다", splitModels);

  // ── 사용량 ──
  const usage = await readAntigravityAccountUsage(5000);
  check(usage.windowsAvailable && usage.windows.length === 1 && usage.windows[0].utilization === 25 && usage.windows[0].windowMinutes === 10080 && usage.windows[0].resetsAt === "2026-12-10T00:00:00.000Z", "사용량: used = 1 - remaining_fraction, 창 길이와 초기화 시각", usage);
  check(JSON.stringify(usageFromAntigravity({ command: { data: { groups: [{ buckets: [{ id: "a", window: "daily", remaining_fraction: 1.5 }, { id: "b" }, { id: "c", window: "weird", remaining_fraction: 0 }] }] } } }))
    === JSON.stringify({ windowsAvailable: true, windows: [{ key: "a", utilization: 0, resetsAt: null, windowMinutes: 1440 }, { key: "c", utilization: 100, resetsAt: null }] }), "사용량: 범위를 벗어난 값은 0~100으로 맞추고 읽지 못한 칸은 건너뛴다");
  check(usageFromAntigravity({}).windowsAvailable === false && usageFromAntigravity(null).windows.length === 0, "사용량: 모르는 모양은 빈 목록이다(지어내지 않는다)");
  process.env.FAKE_AGY_USAGE = "fail";
  check(await readAntigravityAccountUsage(3000).then(() => false, () => true), "사용량: 실패하면 던진다");
  process.env.FAKE_AGY_USAGE = "hang";
  const t0 = Date.now();
  check(await readAntigravityAccountUsage(400).then(() => false, () => true) && Date.now() - t0 < 3000, "사용량: 시간 안에 답이 없으면 던진다");
  await sleep(300);
  const upid = calls().filter((c) => c.method === "__usage").at(-1)!.params.pid as number;
  check(!alive(upid), "사용량: 시간이 지나 던질 때 자식을 남기지 않는다");
  check(antigravityServices.usage === readAntigravityAccountUsage, "사용량: 서비스와 세션이 같은 함수를 쓴다");

  // ── 모델 목록 ──
  const models = parseAntigravityModelsOutput("Fetching available models...\ngemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\ngemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n");
  check(models.length === 2 && models[0].value === "gemini-4-hydrogen-high" && models[0].displayName === "Gemini 4 Hydrogen (High)", "모델 목록: 안내 줄은 건너뛰고 슬러그와 이름을 읽는다", models);
  process.env.FAKE_AGY_MODELS = "ok";
  const bg = await antigravityServices.listBackgroundModels();
  check(bg.length === 3 && bg.every((m) => !m.followsAccountDefault && !m.movingAlias), "배경 작업 모델 목록은 agy models 그대로다", bg);

  fs.rmSync(fake.dir, { recursive: true, force: true });
  console.log(`\nantigravity_auth: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
