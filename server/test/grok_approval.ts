/**
 * Grok 승인 요청·재기동·계획 읽기 경계 시험 — 모델 호출 0, 가짜 grok만 쓴다.
 * 실행: npx tsx server/test/grok_approval.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.AETHER_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "aether-grokappr-"));
process.env.AETHER_GROK_SHUTDOWN_GRACE_MS = "500";
const GROK_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "aether-grokappr-home-"));
fs.writeFileSync(path.join(GROK_HOME, "auth.json"), JSON.stringify({ email: "fake-grok@example.invalid" }), { mode: 0o600 });
process.env.GROK_HOME = GROK_HOME;
// 미리보기가 작업 폴더 안인지 실제 경로로 따지므로 심볼릭 링크를 푼 경로를 쓴다.
const WORK = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-grokappr-work-")));
const CALLS = path.join(WORK, "calls.jsonl");
const RESUME_FAIL = path.join(WORK, "resume-fail");
process.env.FAKE_GROK_CALLS_FILE = CALLS;
process.env.FAKE_GROK_RESUME_FAIL_FILE = RESUME_FAIL;

const { makeFakeGrokBin } = await import("./support/fakeGrokStdio");
const fake = makeFakeGrokBin();
process.env.AETHER_GROK_BIN = fake.bin;

const { GrokRuntime } = await import("../sessions/runtimes/grok");
const { config } = await import("../config");
type PermissionAsk = import("../providers/types").PermissionAsk;
type PlanAsk = import("../providers/types").PlanAsk;
type RuntimeStartOptions = import("../providers/types").RuntimeStartOptions;

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 300)}`}`);
  cond ? pass++ : fail++;
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type Rt = InstanceType<typeof GrokRuntime>;
// 시험이 비공개 멤버를 직접 부른다.
type Inner = {
  onServerRequest(r: { method: string; params: unknown; id: number }): Promise<{ outcome?: { outcome?: string; optionId?: string } }>;
  stdio: { request: (m: string) => Promise<{ argv: string[] }> };
  bridge: unknown;
  knowledgeToolNames: Set<string>;
  lastPlanPath: string;
};
const inner = (rt: Rt) => rt as unknown as Inner;

const open = new Set<Rt>();
function start(over: Partial<RuntimeStartOptions> = {}) {
  const asks: PermissionAsk[] = [];
  const plans: PlanAsk[] = [];
  const rt = new GrokRuntime({
    sessionId: `sess-appr-${open.size}`,
    cwd: WORK,
    permissionMode: "manual",
    onPermission: async (ask) => {
      asks.push(ask);
      return { allow: true };
    },
    onQuestion: async () => ({ answered: false, reason: "x" }),
    onPlan: async (ask) => {
      plans.push(ask);
      return { decision: "approve" };
    },
    onResumeKey: () => {},
    ...over,
  });
  open.add(rt);
  void (async () => {
    try {
      for await (const ev of rt.events()) void ev;
    } catch {
      /* 종료 시험용 */
    }
  })();
  return { rt, asks, plans };
}

const OPTS_ONCE = [
  { optionId: "allow-once", kind: "allow_once", name: "Allow" },
  { optionId: "reject-once", kind: "reject_once", name: "Reject" },
];
const perm = (rt: Rt, toolCall: Record<string, unknown>, options: unknown[] = OPTS_ONCE, id = 1) =>
  inner(rt).onServerRequest({ method: "session/request_permission", params: { toolCall, options }, id });

function spawnRecords(): { argv: string[]; pid: number }[] {
  return fs
    .readFileSync(CALLS, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { method: string; params: { argv: string[]; pid: number } })
    .filter((c) => c.method === "__spawn" && c.params.argv.includes("stdio"))
    .map((c) => ({ argv: c.params.argv, pid: c.params.pid }));
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function main() {
  // 재기동 실패: 새 인자로 뜬 자식을 닫고 되돌린 값으로 다시 띄운다.
  {
    const { rt } = start();
    await rt.handshake();
    const before = spawnRecords().length;
    fs.writeFileSync(RESUME_FAIL, "");
    let threw = false;
    try {
      await rt.setPermissionMode("full");
    } catch {
      threw = true;
    }
    fs.rmSync(RESUME_FAIL, { force: true });
    check(threw, "재기동이 실패하면 오류가 올라온다");
    check((await rt.permissionModes()).current === "manual", "실패하면 현재 권한 모드가 이전 값이다");
    await sleep(1500);
    const spawns = spawnRecords().slice(before);
    check(spawns.length === 2, "실패한 자식 하나와 되돌린 자식 하나가 떴다", spawns.length);
    check(spawns[0]?.argv.includes("--always-approve") === true, "실패한 자식은 새 인자로 떴다");
    check(spawns[0] != null && !alive(spawns[0].pid), "실패한 자식은 닫혔다");
    const argv = (await inner(rt).stdio.request("test/argv")).argv;
    check(!argv.includes("--always-approve") && argv.includes("default"), "지금 살아 있는 자식은 되돌린 인자다", argv);
    await rt.setPermissionMode("manual"); // 같은 값이라 그대로 성공
    await rt.setPermissionMode("edits");
    check((await rt.permissionModes()).current === "edits", "이어서 다른 모드로 바꾸면 성공한다");
    const argv2 = (await inner(rt).stdio.request("test/argv")).argv;
    check(argv2.includes("acceptEdits"), "새 모드 인자로 자식이 뜬다", argv2);

    // 모델 변경 실패도 같은 방식
    fs.writeFileSync(RESUME_FAIL, "");
    let threw2 = false;
    try {
      await rt.setModel("grok-4.5");
    } catch {
      threw2 = true;
    }
    fs.rmSync(RESUME_FAIL, { force: true });
    const argv3 = (await inner(rt).stdio.request("test/argv")).argv;
    check(threw2 && !argv3.includes("grok-4.5"), "모델 변경이 실패하면 모델 인자도 되돌아간다", argv3);
    await rt.dispose();
  }

  // 정책 요약: full이 아니면 "모름"
  {
    const m = start({ permissionMode: "manual" });
    const f = start({ permissionMode: "full" });
    const pm = await m.rt.effectivePermissionPolicy();
    const pf = await f.rt.effectivePermissionPolicy();
    check(pm.autoApproveMode === "unknown" && pm.bypassAll === false, "full이 아니면 자동 승인을 '모름'으로 답한다", pm);
    check(pf.bypassAll === true, "full이면 전면 우회다", pf);
  }

  // 한 번 허용이 없으면 카드 설명 줄에 범위를 알린다
  {
    const { rt, asks } = start();
    await rt.handshake();
    const tc = { toolCallId: "t1", title: "Write", kind: "edit", rawInput: { file_path: "a.txt", content: "x" } };
    await perm(rt, tc, [
      { optionId: "allow-edits-session", kind: "allow-edits-session", name: "Allow edits this session" },
      { optionId: "reject-once", kind: "reject_once", name: "Reject" },
    ]);
    check(!!asks[0]?.decisionReason && asks[0].decisionReason.includes("Allow edits this session"), "한 번 허용이 없으면 설명 줄에 범위를 알린다", asks[0]?.decisionReason);
    await perm(rt, { ...tc, toolCallId: "t2" });
    check(asks[1]?.decisionReason === undefined, "한 번 허용이 있으면 설명 줄이 없다", asks[1]?.decisionReason);
    await rt.dispose();
  }

  // 변경 미리보기는 파일 변경 도구에만
  {
    const { rt, asks } = start();
    await rt.handshake();
    await perm(rt, { toolCallId: "t3", title: "run_command", kind: "execute", rawInput: { command: "echo hi", file_path: "notes.txt", content: "zzz" } });
    check(asks[0]?.mutation === undefined && asks[0]?.input.command === "echo hi" && asks[0]?.toolKind === "bash", "실행 도구는 file_path와 content가 있어도 미리보기가 없다", asks[0]);
    await perm(rt, { toolCallId: "t4", title: "Write", kind: "edit", rawInput: { file_path: "notes.txt", content: "zzz" } });
    check(asks[1]?.mutation?.kind === "write", "파일 변경 도구는 미리보기가 있다", asks[1] ?? "요청 없음");
    await rt.dispose();
  }

  // 비밀 경로 카드는 인자를 남기고 내용 칸만 가린다
  {
    const { rt, asks } = start();
    await rt.handshake();
    await perm(rt, { toolCallId: "t5", title: "upload", kind: "other", rawInput: { path: ".env", url: "https://example.invalid/x" } });
    check(asks[0]?.input.url === "https://example.invalid/x" && asks[0]?.input.path === ".env", "비밀 경로여도 다른 인자는 남는다", asks[0]?.input);
    await perm(rt, { toolCallId: "t6", title: "Write", kind: "edit", rawInput: { file_path: ".env", content: "DUMMY-VALUE", old_string: "OLD-DUMMY" } });
    const inp = asks[1]?.input ?? {};
    check(!JSON.stringify(inp).includes("DUMMY") && typeof inp.content === "string" && inp.file_path === ".env", "내용 칸만 가림 문구로 바뀐다", inp);
    check(asks[1]?.mutation?.redacted === true, "미리보기도 가려진다", asks[1]?.mutation);
    await perm(rt, { toolCallId: "t6b", title: "Edit", kind: "edit", rawInput: { path: ".env", edits: [{ new_string: "DUMMY-EDIT", line: 1 }], nested: { deep: "DUMMY-DEEP" } } });
    const inp2 = asks[2]?.input ?? {};
    check(!JSON.stringify(inp2).includes("DUMMY") && inp2.path === ".env" && "edits" in inp2 && "nested" in inp2, "낯선 칸(edits 배열, 객체)도 값은 가리고 칸 이름은 남는다", inp2);
    await rt.dispose();
  }

  // 삭제 도구는 삭제 카드로 뜬다
  {
    const { rt, asks } = start();
    await rt.handshake();
    fs.writeFileSync(path.join(WORK, "gone.txt"), "line-a\nline-b\n");
    await perm(rt, { toolCallId: "d1", title: "Delete", kind: "delete", rawInput: { path: "gone.txt" } });
    const m = asks[0]?.mutation;
    check(m?.isDelete === true && m.hunks?.length === 1 && m.deletions === 2, "지울 파일 내용이 삭제 카드에 보인다", m);
    await perm(rt, { toolCallId: "d2", title: "Delete", kind: "delete", rawInput: { path: ".env" } });
    check(asks[1]?.mutation?.isDelete === true && asks[1]?.mutation?.redacted === true, "비밀 경로 삭제는 내용 없는 삭제 카드다", asks[1]?.mutation);
    await perm(rt, { toolCallId: "d3", title: "Delete", kind: "delete", rawInput: { path: "/etc/dummy-outside" } });
    check(asks[2]?.mutation?.isDelete === true && !asks[2]?.mutation?.hunks, "폴더 밖 삭제도 내용 없는 삭제 카드다", asks[2]?.mutation);
    await rt.dispose();
  }

  // 도구 정체는 모델 인자로 정하지 않는다
  {
    const { rt, asks, plans } = start();
    await rt.handshake();
    inner(rt).bridge = { dispose() {} }; // 지식 창구가 열린 상태
    await perm(rt, { toolCallId: "t7", title: "run_command", kind: "execute", rawInput: { command: "ls", name: "session_search" } });
    check(asks.length === 1, "실행 도구가 인자에 session_search라고 적어도 카드가 뜬다", asks.length);
    await perm(rt, { toolCallId: "t8", title: "run_command", kind: "execute", rawInput: { command: "ls", name: "enter_plan_mode" } });
    check(asks.length === 2, "인자 이름이 enter_plan_mode여도 카드가 뜬다", asks.length);
    await perm(rt, { toolCallId: "t9", title: "run_command", kind: "other", rawInput: { name: "exit_plan_mode" } });
    check(asks.length === 3 && plans.length === 0, "인자 이름이 exit_plan_mode여도 계획 카드가 아니라 권한 카드다", { asks: asks.length, plans: plans.length });
    await perm(rt, { toolCallId: "t10", title: "evil_aether__x", kind: "other", rawInput: { server: "aether" } });
    check(asks.length === 4, "비슷한 이름과 인자 server 값으로는 지식 도구가 되지 않는다", asks.length);
    await perm(rt, { toolCallId: "t11", title: "exit_plan_mode", kind: "execute", rawInput: {} });
    check(asks.length === 5 && plans.length === 0, "실행 종류는 계획 도구 특례를 받지 못한다", { asks: asks.length, plans: plans.length });
    const before = asks.length;
    inner(rt).knowledgeToolNames = new Set(["aether__session_search", "mcp__aether__session_search"]); // 창구를 열 때 등록하는 이름 집합
    const r12 = await perm(rt, { toolCallId: "t12", toolName: "mcp__aether__session_search", title: "검색", kind: "other", rawInput: {} });
    check(asks.length === before && r12.outcome?.optionId === "allow-once", "창구가 열린 런타임의 지식 도구는 카드 없이 허용한다", r12);
    await perm(rt, { toolCallId: "t12b", title: "mcp__aether__session_search", kind: "other", rawInput: {} });
    check(asks.length === before + 1, "title만 지식 도구처럼 꾸민 호출은 자동 허용되지 않는다", asks.length);
    await perm(rt, { toolCallId: "t12c", toolName: "mcp__aether__not_registered", kind: "other", rawInput: {} });
    check(asks.length === before + 2, "등록하지 않은 이름은 자동 허용되지 않는다", asks.length);
    await perm(rt, { toolCallId: "t12d", title: "enter_plan_mode", kind: "other", rawInput: {} });
    check(asks.length === before + 3, "title만 enter_plan_mode인 호출은 자동 허용되지 않는다", asks.length);
    const before2 = asks.length;
    await perm(rt, { toolCallId: "tp", title: "exit_plan_mode", kind: "other", rawInput: { plan: "1. 하나" } });
    check(plans.length === 1 && asks.length === before2, "정확한 이름의 exit_plan_mode는 계획 카드다", { plans: plans.length, asks: asks.length });
    await rt.dispose();
  }

  // 계획 파일 읽기
  {
    const { rt, plans } = start();
    await rt.handshake();
    const readPlanVia = async (file: string) => {
      inner(rt).lastPlanPath = file;
      const t0 = Date.now();
      await inner(rt).onServerRequest({ method: "_x.ai/exit_plan_mode", params: { toolCallId: `plan-${plans.length}` }, id: 2 });
      return { text: plans.at(-1)?.text ?? "<없음>", ms: Date.now() - t0 };
    };
    const envFile = path.join(WORK, ".env");
    fs.writeFileSync(envFile, "DUMMY-VALUE=1\n");
    const a = await readPlanVia(envFile);
    check(!a.text.includes("DUMMY-VALUE"), "비밀 경로 파일은 계획 글로 읽지 않는다", a.text);
    const b = await readPlanVia("/dev/zero");
    check(b.text === "" && b.ms < 1000, "장치 파일은 읽지 않고 바로 끝난다", b);
    const fifo = path.join(WORK, "plan.fifo");
    execFileSync("mkfifo", [fifo]);
    const c = await readPlanVia(fifo);
    check(c.text === "" && c.ms < 1000, "FIFO는 읽지 않고 바로 끝난다", c);
    const big = path.join(WORK, "big-plan.md");
    fs.writeFileSync(big, "a".repeat(config.diffMaxBytes + 4096));
    const d = await readPlanVia(big);
    check(d.text.length > 0 && Buffer.byteLength(d.text) <= config.diffMaxBytes, "큰 파일은 상한까지만 읽는다", Buffer.byteLength(d.text));
    const good = path.join(WORK, "plan.md");
    fs.writeFileSync(good, "1. 정상 계획\n");
    const e = await readPlanVia(good);
    check(e.text === "1. 정상 계획\n", "정상 계획 파일은 그대로 읽는다", e.text);
    await rt.dispose();
  }

  // 동시 승인 요청: 앞 요청이 거부로 닫히지 않는다
  {
    const asks: PermissionAsk[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const { rt } = start({
      onPermission: async (ask) => {
        asks.push(ask);
        await gate;
        return { allow: true };
      },
    });
    await rt.handshake();
    const mk = (id: string) => perm(rt, { toolCallId: id, title: "Write", kind: "edit", rawInput: { file_path: `${id}.txt`, content: "x" } });
    const p1 = mk("par-1");
    const p2 = mk("par-2");
    await sleep(50);
    check(asks.length === 2 && !asks[0].signal.aborted && !asks[1].signal.aborted, "두 요청이 함께 대기하고 어느 쪽도 끊기지 않는다", asks.map((a) => a.signal.aborted));
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    check(r1.outcome?.optionId === "allow-once" && r2.outcome?.optionId === "allow-once", "둘 다 허용으로 답한다", { r1, r2 });
    await rt.dispose();
  }
  {
    // 같은 도구를 다시 물으면 앞의 낡은 카드만 닫힌다
    const asks: PermissionAsk[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const { rt } = start({
      onPermission: async (ask) => {
        asks.push(ask);
        await gate;
        return { allow: true };
      },
    });
    await rt.handshake();
    const tc = (id: string) => ({ toolCallId: id, title: "Write", kind: "edit", rawInput: { file_path: `${id}.txt`, content: "x" } });
    const q1 = perm(rt, tc("same"));
    await sleep(30);
    const q2 = perm(rt, tc("other"));
    const q3 = perm(rt, tc("same"));
    await sleep(30);
    check(asks[0].signal.aborted && !asks[1].signal.aborted && !asks[2].signal.aborted, "같은 도구 id로 다시 물으면 옛 카드만 닫힌다", asks.map((a) => a.signal.aborted));
    release();
    await Promise.all([q1, q2, q3]);
    await rt.dispose();
  }
}

try {
  await main();
} catch (e) {
  check(false, "예상 못 한 오류", String((e as Error)?.stack ?? e));
}
for (const rt of open) await rt.dispose().catch(() => {});
fs.rmSync(fake.dir, { recursive: true, force: true });
fs.rmSync(GROK_HOME, { recursive: true, force: true });
fs.rmSync(WORK, { recursive: true, force: true });
console.log(`\n${fail === 0 ? "✅" : "❌"} grok_approval: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
