/**
 * Claude 어댑터가 SDK query에 넘기는 옵션 — 가짜 SDK 모듈로 받아 확인한다(모델 호출 0, 프로세스 0).
 * ⚠️ 훅은 앱 코드 import보다 먼저 걸려야 하므로 앱 코드는 전부 동적 import다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerHooks } from "node:module";

process.env.AETHER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "aether-claude-qopts-"));
process.env.AETHER_CLAUDE_BIN = process.execPath;

// 가짜 SDK: query가 받은 options를 기록하고, 빈 흐름과 필요한 제어 함수만 가진 객체를 돌려준다.
const FAKE_SDK = `
export const recorded = (globalThis.__qopts ??= []);
export function query({ options }) {
  recorded.push(options);
  return {
    [Symbol.asyncIterator]() { return { next: async () => ({ done: true, value: undefined }) }; },
    supportedModels: async () => [],
    setPermissionMode: async () => {},
    close() {},
    interrupt: async () => {},
  };
}
export const createSdkMcpServer = () => ({});
export const tool = () => ({});
`;
const SDK = ["@anthropic-ai", "claude-agent-sdk"].join("/");
const fakeUrl = `data:text/javascript,${encodeURIComponent(FAKE_SDK)}`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === SDK) return { url: fakeUrl, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

let pass = 0;
let fail = 0;
const check = (c: boolean, n: string, detail?: unknown) => {
  console.log(`  ${c ? "✅" : "❌"} ${n}${c || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  c ? pass++ : fail++;
};

const { ClaudeRuntime } = await import("../sessions/runtimes/claude");
type PermissionMode = import("../../shared/http").PermissionMode;
const recorded = ((globalThis as { __qopts?: Array<Record<string, any>> }).__qopts ??= []);

const start = async (permissionMode: PermissionMode | undefined) => {
  recorded.length = 0;
  const rt = new ClaudeRuntime({
    sessionId: `qopts-${permissionMode ?? "none"}`,
    cwd: os.tmpdir(),
    permissionMode,
    isolation: { mcpServers: {} }, // 지식 MCP 빌드를 건너뛴다
    onPermission: async () => ({ allow: false, message: "시험" }),
    onQuestion: async () => ({ answered: false, reason: "시험" }),
    onResumeKey: () => {},
  } as never);
  await (rt as unknown as { qh: Promise<unknown> }).qh;
  return { rt, options: recorded[0] };
};

console.log("=== 우회 허용 플래그를 넘기지 않는다 ===");
for (const [wanted, sdk] of [["manual", "default"], ["edits", "acceptEdits"], [undefined, "default"], ["full", "acceptEdits"]] as const) {
  const { options } = await start(wanted);
  check(!options.allowDangerouslySkipPermissions, `${wanted ?? "미지정"}: allowDangerouslySkipPermissions 없음`, options.allowDangerouslySkipPermissions);
  check(options.permissionMode === sdk, `${wanted ?? "미지정"}: SDK 모드 ${sdk}`, options.permissionMode);
}

console.log("=== 하위 에이전트 모드 거부 훅 ===");
const { rt, options } = await start("manual");
const hook = options.hooks.PreToolUse[0].hooks[0] as (i: unknown) => Promise<Record<string, any>>;
const denied = (r: Record<string, any>) => r.hookSpecificOutput?.permissionDecision === "deny" && !!r.hookSpecificOutput.permissionDecisionReason;
for (const mode of ["bypassPermissions", "acceptEdits", "auto"]) {
  check(denied(await hook({ hook_event_name: "PreToolUse", agent_id: "a1", permission_mode: mode })), `수동 세션: 하위 에이전트 ${mode} 거부`);
}
check(!denied(await hook({ agent_id: "a1", permission_mode: "plan" })), "하위 에이전트 plan은 통과");
check(!denied(await hook({ agent_id: "a1", permission_mode: "default" })), "하위 에이전트 default는 통과");
check(!denied(await hook({ permission_mode: "bypassPermissions" })), "메인 스레드(agent_id 없음)는 통과");
await rt.setPermissionMode("edits");
check(denied(await hook({ agent_id: "a1", permission_mode: "bypassPermissions" })), "edits 세션: 더 넓은 bypass 하위 에이전트 거부");
check(denied(await hook({ agent_id: "a1", permission_mode: "auto" })), "edits 세션: 더 넓은 auto 하위 에이전트 거부");
check(!denied(await hook({ agent_id: "a1", permission_mode: "acceptEdits" })), "edits 세션: 같은 acceptEdits는 통과");
(rt as unknown as { permissionMode: string }).permissionMode = "auto"; // 가짜 SDK는 자동 모드를 지원하지 않아 값을 직접 넣는다
check(denied(await hook({ agent_id: "a1", permission_mode: "bypassPermissions" })), "auto 세션: bypass 하위 에이전트 거부");
check(!denied(await hook({ agent_id: "a1", permission_mode: "auto" })), "auto 세션: 같은 auto는 통과");
await rt.setPermissionMode("full");
check(!denied(await hook({ agent_id: "a1", permission_mode: "bypassPermissions" })), "full 세션으로 바꾸면 통과");
const allowed = (r: Record<string, any>) => r.hookSpecificOutput?.permissionDecision === "allow";
check(allowed(await hook({ agent_id: "a1", tool_name: "Bash", permission_mode: "default" })), "full 세션: 하위 에이전트의 일반 도구는 허용");
check(!allowed(await hook({ agent_id: "a1", tool_name: "AskUserQuestion" })), "full 세션: 질문 도구는 허용하지 않는다(기존 경로)");
check(!allowed(await hook({ agent_id: "a1", tool_name: "ExitPlanMode" })), "full 세션: 계획 종료는 허용하지 않는다(기존 경로)");
check(!allowed(await hook({ tool_name: "Bash" })), "full 세션: 메인 스레드는 기존 경로");
for (const m of ["manual", "edits", "auto"] as const) {
  (rt as unknown as { permissionMode: string }).permissionMode = m;
  check(!allowed(await hook({ agent_id: "a1", tool_name: "Bash", permission_mode: "default" })), `${m} 세션: allow를 돌려주지 않는다`);
}
await rt.setPermissionMode("manual");
check(denied(await hook({ agent_id: "a1", permission_mode: "bypassPermissions" })), "다시 manual이면 거부");

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
