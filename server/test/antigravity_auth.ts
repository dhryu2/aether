/**
 * Antigravity 인증(로그인 상태 조회)과 사용량 변환 검증 — 가짜 agy, 모델 호출 0.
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

const { antigravityAuth, __resetAntigravityAuthForTest } = await import("../providers/antigravity/auth");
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
  check(antigravityServices.credentials === undefined && !!antigravityServices.auth, "인증 방식 선택은 없고 상태 조회만 한다");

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
  check(
    JSON.stringify(usageFromAntigravity({
      command: {
        data: {
          groups: [
            { name: "Gemini Models", buckets: [{ id: "gemini-weekly", window: "weekly", remaining_fraction: 0.9 }, { id: "gemini-5h", window: "5h", remaining_fraction: 0.6 }] },
            { name: "Claude and GPT models", buckets: [{ id: "3p-weekly", window: "weekly", remaining_fraction: 0.05 }, { id: "3p-5h", window: "5h", remaining_fraction: 1 }] },
          ],
        },
      },
    })) === JSON.stringify({
      windowsAvailable: true,
      windows: [
        { key: "gemini-weekly", utilization: 10, resetsAt: null, windowMinutes: 10080, group: "Gemini Models" },
        { key: "gemini-5h", utilization: 40, resetsAt: null, windowMinutes: 300, group: "Gemini Models" },
        { key: "3p-weekly", utilization: 95, resetsAt: null, windowMinutes: 10080, group: "Claude and GPT models" },
        { key: "3p-5h", utilization: 0, resetsAt: null, windowMinutes: 300, group: "Claude and GPT models" },
      ],
    }),
    "사용량: 모델 그룹 이름과 5h 창 길이를 함께 옮긴다",
  );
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
