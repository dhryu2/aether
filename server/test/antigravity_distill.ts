/**
 * Antigravity 배경 작업(도구 차단 실행) 검증 — 가짜 agy 스크립트, 모델 호출 0.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.AETHER_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "aether-agydistill-"));
process.env.AETHER_DISTILL_TIMEOUT_MS = "1500";
process.env.AETHER_ANTIGRAVITY_DISTILL_MODEL = "gemini-4-hydrogen-low";
const CALLS_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "aether-agydistill-calls-")), "calls.jsonl");
process.env.FAKE_AGY_CALLS_FILE = CALLS_FILE;
process.env.FAKE_AGY_UNKNOWN_MODELS = "gemini-bogus";

const { makeFakeAntigravityBin } = await import("./support/fakeAntigravityStdio");
const fake = makeFakeAntigravityBin();
process.env.AETHER_ANTIGRAVITY_BIN = fake.bin;

const { runAntigravityDistill, distillArgv, isolationViolation, purgeOrphanAntigravityDistillDirs, DISTILL_SETTINGS, DISTILL_HOOKS } = await import("../providers/antigravity/distill");
await import("../providers/registry"); // 못 박은 배경 작업 모델 조회를 연결한다
const { UnknownModelNameError } = await import("../providers/distillModel");

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 500)}`}`);
  cond ? pass++ : fail++;
}
type Call = { method: string; params: Record<string, unknown> };
const distillCalls = (): Call[] => {
  try {
    return fs.readFileSync(CALLS_FILE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call).filter((c) => c.method === "__distill");
  } catch {
    return [];
  }
};
const lastCall = () => distillCalls().at(-1)!.params as { argv: string[]; cwd: string; hooks: string | null; cwdEntries: string[] };
const fails = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e);

async function main() {
  // ── 정상 ──
  const text = await runAntigravityDistill("요약해 줘 @@ok@@", "/ignored", { use: "explicit", model: "gemini-4-hydrogen-low" });
  check(text === "받음: 요약해 줘 @@ok@@", "정상: 결과 글을 돌려준다", text);
  const c = lastCall();
  check(c.argv.join(" ") === distillArgv("gemini-4-hydrogen-low", 1500).join(" "), "정상: 인자가 distillArgv와 같다", c.argv);
  check(c.argv.includes("--input-format") && c.argv[c.argv.indexOf("--input-format") + 1] === "stream-json" && c.argv[c.argv.indexOf("--output-format") + 1] === "stream-json", "정상: 입출력 모두 stream-json이다");
  check(!c.argv.includes("-p") && !c.argv.includes("--print") && !c.argv.includes("--prompt"), "정상: -p를 쓰지 않는다(stream-json 입력과 함께 못 쓴다)");
  check(c.argv[c.argv.indexOf("--print-timeout") + 1] === "2s", "정상: 시간 제한은 단위가 붙은 기간 문자열이다", c.argv);
  check(c.argv[c.argv.indexOf("--settings") + 1] === DISTILL_SETTINGS && c.argv[c.argv.indexOf("--model") + 1] === "gemini-4-hydrogen-low", "정상: --settings와 --model이 들어간다");
  check(!c.argv.join(" ").includes("요약해 줘"), "정상: 프롬프트는 명령줄이 아니라 표준입력으로 간다");
  check(c.hooks === DISTILL_HOOKS && JSON.parse(c.hooks!)["aether-deny-all"].PreToolUse[0].hooks[0].command === "exit 1", "정상: 작업 폴더에 모든 도구를 막는 훅 파일이 있다", c.hooks);
  check(c.cwdEntries.join() === ".agents" && c.cwd.startsWith(fs.realpathSync(os.tmpdir())), "정상: 빈 임시 작업 폴더(시스템 임시 폴더 아래)에서 돈다", c);
  check(!fs.existsSync(c.cwd), "정상: 끝나면 임시 폴더를 지운다");
  const deny = (JSON.parse(DISTILL_SETTINGS) as { permissions: { deny: string[] } }).permissions.deny;
  check(["read_file", "write_file", "command", "read_url", "execute_url", "mcp", "unsandboxed"].every((t) => deny.includes(`${t}(*)`)), "설정: deny 규칙이 일곱 가지를 막는다", deny);

  // ── 모델 고르기 ──
  await runAntigravityDistill("a", "", { use: "account_default" });
  check(!lastCall().argv.includes("--model"), "계정 기본이면 --model을 넘기지 않는다");
  await runAntigravityDistill("b", "");
  check(lastCall().argv[lastCall().argv.indexOf("--model") + 1] === "gemini-4-hydrogen-low", "옵션이 없으면 운영자가 못 박은 모델을 쓴다", lastCall().argv);
  const unknown = await fails(runAntigravityDistill("c", "", { use: "explicit", model: "gemini-bogus" }));
  check(unknown instanceof UnknownModelNameError, "모르는 모델은 UnknownModelNameError다(다른 모델로 넘어가지 않는다)", unknown?.message);
  check(!distillArgv(undefined, 60_000).includes("--model") && distillArgv(undefined, 60_000).includes("60s"), "distillArgv: 모델이 없으면 --model이 없다");

  // ── 격리 감시 ──
  const t0 = Date.now();
  const broken = await fails(runAntigravityDistill("@@tool-done@@", ""));
  check(!!broken && /도구|tool/i.test(broken.message) && Date.now() - t0 < 1400, "도구가 끝까지 실행되면 즉시 죽이고 격리 실패로 던진다", { msg: broken?.message, ms: Date.now() - t0 });
  const sub = await fails(runAntigravityDistill("@@subagent@@", ""));
  check(!!sub && /도구|tool/i.test(sub.message), "하위 에이전트가 생기면 격리 실패로 던진다", sub?.message);
  check(await runAntigravityDistill("@@tool-error@@ 거절된 시도", "") === "받음: @@tool-error@@ 거절된 시도", "거절된 도구 시도(ERROR)는 막힌 것이므로 계속 진행한다");
  const stuck = await fails(runAntigravityDistill("@@tool-stuck@@ 끝나지 않은 도구", ""));
  check(!!stuck && /도구를 쓰려고/.test(stuck.message) && !stuck.message.includes("받음"), "감시: 성공으로 끝났는데 거절(ERROR)로 끝나지 않은 도구 단계가 있으면 격리 위반이다", stuck?.message);
  check(await runAntigravityDistill("@@tool-resolved@@ 같은 단계가 나중에 거절됨", "") === "받음: @@tool-resolved@@ 같은 단계가 나중에 거절됨", "감시: 같은 단계(step_index)의 마지막 상태가 ERROR면 위반이 아니다");
  check(await runAntigravityDistill("@@split@@ 쪼개짐", "") === "한글 응답", "출력 청크 사이에서 쪼개진 한글도 깨지지 않는다");
  check(isolationViolation({ event: "step_update", step_type: "tool", state: "DONE" }) === "tool" && isolationViolation({ step_type: "tool", state: "ERROR" }) === null && isolationViolation({ event: "result" }) === null, "감시: 최상위에 있어도 DONE만 위반이다");
  check(isolationViolation({ step_type: "model", state: "RUNNING", subagent_info: { subagents: [] } }) === null && isolationViolation({ step_type: "model", subagent_info: { subagents: [{}] } }) === "subagent", "감시: 하위 에이전트 목록이 비어 있으면 위반이 아니다");

  // ── 실패·빈 글·시간 초과 ──
  const empty = await fails(runAntigravityDistill("@@empty@@", ""));
  check(!!empty && /빈 결과|empty/i.test(empty.message), "빈 글은 빈 성공이 아니라 던진다", empty?.message);
  const failed = await fails(runAntigravityDistill("@@fail@@", ""));
  check(!!failed && /boom/.test(failed.message), "실패하면 사유와 함께 던진다", failed?.message);
  const t1 = Date.now();
  const slow = await fails(runAntigravityDistill("@@hang@@", ""));
  check(!!slow && /1500ms/.test(slow.message) && Date.now() - t1 < 6000, "시간이 지나면 죽이고 던진다", { msg: slow?.message, ms: Date.now() - t1 });
  const flood = await fails(runAntigravityDistill("@@flood@@", ""));
  check(!!flood && /상한|limit/i.test(flood.message), "출력이 상한을 넘으면 실패로 끝낸다", flood?.message);
  const left = distillCalls().filter((x) => fs.existsSync((x.params as { cwd: string }).cwd));
  check(left.length === 0, "어떤 경우에도 임시 폴더가 남지 않는다", left.map((x) => (x.params as { cwd: string }).cwd));

  // ── 부팅 때 정리 ──
  const orphan = fs.mkdtempSync(path.join(os.tmpdir(), "aether-antigravity-distill-"));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "aether-other-"));
  purgeOrphanAntigravityDistillDirs();
  check(!fs.existsSync(orphan) && fs.existsSync(other), "부팅 정리는 남은 배경 작업 폴더만 지운다");
  fs.rmSync(other, { recursive: true, force: true });

  fs.rmSync(fake.dir, { recursive: true, force: true });
  console.log(`\nantigravity_distill: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
