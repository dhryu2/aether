import { reportError } from "../../observability/report";
import { classifyError } from "../../observability/event";
/**
 * Antigravity 배경 작업 — 도구를 못 쓰는 격리 실행기.
 *
 * 대화 런타임은 ACP이고 배경 작업만 `agy --input-format stream-json` 한 번 실행이다. 프롬프트는 명령줄이
 * 아니라 표준입력으로 넘긴다(길어지면 인자 길이 한도에 걸린다).
 *
 * 도구 차단은 두 겹과 감시다. 설정의 deny 규칙만으로는 웹 검색과 하위 에이전트가 실행됐다(실측).
 *   1. `--settings`의 permissions.deny로 파일·명령·URL·MCP를 거절한다.
 *   2. 빈 작업 폴더의 `.agents/hooks.json`에 모든 도구 호출 전에 실패하는 훅을 둔다. 실패한 훅은 호출을 거절한다.
 *   3. 표준출력에서 도구가 실제로 끝났거나(DONE) 하위 에이전트가 생기면 즉시 죽이고 격리 실패로 던진다.
 *      거절된 시도(ERROR)는 막힌 것이므로 계속 진행한다.
 *
 * 실패·타임아웃·빈 글은 throw한다. 빈 성공으로 치면 그 대화 구간의 기억이 영구히 유실된다.
 * 모델은 이름만 넘긴다. 이 CLI에는 모델과 별개인 강도 지정이 이름 안에 들어 있어 effort는 쓰지 않는다.
 * 로그인 토큰은 읽거나 복사하지 않고 HOME도 바꾸지 않는다(키체인 로그인을 그대로 쓴다).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "../../config";
import { st } from "../../i18n";
import { UnknownModelNameError, pinnedModel, resolveAndApply } from "../distillModel";
import type { DistillOptions, RuntimeModel } from "../types";
import { runAntigravityCli, spawnAntigravityCli } from "./env";
import { parseAntigravityModelsOutput } from "./models";

const TEMP_PREFIX = "aether-antigravity-distill-";

/** 실측: 이 규칙만으로는 search_web·invoke_subagent가 실행됐다. 그래서 훅과 감시를 함께 쓴다. */
export const DISTILL_SETTINGS = JSON.stringify({
  permissions: { deny: ["read_file(*)", "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "mcp(*)", "unsandboxed(*)"] },
});

/** 모든 도구 호출 전에 `exit 1`로 실패하는 훅. sh와 cmd 모두 `exit 1`을 알아듣는다. */
export const DISTILL_HOOKS = JSON.stringify({
  "aether-deny-all": { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "exit 1", timeout: 10 }] }] },
});

/** 배경 작업 출력(글자 수) 상한. 넘으면 실패로 끝낸다. */
const MAX_DISTILL_OUTPUT_CHARS = 8 * 1024 * 1024;

const UNKNOWN_MODEL_RE = /not recognized as a known model|invalid model selection/i;

export type DistillObservation = {
  text: string;
  /** 끝까지 실행된 도구와 하위 에이전트. 있으면 격리가 깨진 것이다. */
  toolAttempts: string[];
  exitCode: number | null;
  /** 결과 사건의 상태(SUCCESS 등). 결과가 없으면 null. */
  status: string | null;
  error?: string;
  unknownModel: boolean;
  /** 감시가 격리 실패를 보고 자식을 죽였다. */
  killedForIsolation: boolean;
};

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** 줄 안쪽(깊이 3까지)에서 조건에 맞는 객체를 찾는다. 단계 사건이 줄 최상위에 오는지 한 겹 안에 오는지 가리지 않는다. */
function findObject(v: unknown, pick: (o: Record<string, unknown>) => boolean, depth = 0): Record<string, unknown> | null {
  const o = asRecord(v);
  if (!o || depth > 3) return null;
  if (pick(o)) return o;
  for (const child of Object.values(o)) {
    const hit = findObject(child, pick, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/** 줄이 격리 위반(도구가 끝까지 실행됨, 하위 에이전트 생김)이면 그 이름을, 아니면 null. */
export function isolationViolation(line: unknown): string | null {
  const step = findObject(line, (o) => typeof o.step_type === "string");
  if (!step) return null;
  const subagents = asRecord(step.subagent_info)?.subagents;
  if (Array.isArray(subagents) && subagents.length > 0) return "subagent";
  if (step.step_type === "tool" && step.state === "DONE") return String(step.name ?? step.tool_name ?? step.title ?? "tool");
  return null;
}

/** 도구 단계 줄이면 그 단계의 식별자·상태·이름. 같은 단계의 상태가 여러 줄로 오므로 식별자로 마지막 상태를 모은다. */
export function toolStepOf(line: unknown): { key: string; state: string; name: string } | null {
  const step = findObject(line, (o) => typeof o.step_type === "string");
  if (!step || step.step_type !== "tool") return null;
  const name = String(step.name ?? step.tool_name ?? step.title ?? "tool");
  return { key: String(step.step_index ?? name), state: String(step.state ?? ""), name };
}

/** 이번 실행의 모델. 모델이 undefined면 `--model`을 넘기지 않는다(계정 기본 모델). */
function distillChoice(opts: DistillOptions): string | undefined {
  if (opts?.use === "explicit") return opts.model;
  if (opts?.use === "account_default") return undefined;
  return pinnedModel("antigravity");
}

export function distillArgv(model: string | undefined, timeoutMs: number): string[] {
  return [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    // 이 플래그는 Go 기간 문자열이라 단위가 필요하다("20"은 거부된다).
    "--print-timeout",
    `${Math.max(1, Math.ceil(timeoutMs / 1000))}s`,
    "--settings",
    DISTILL_SETTINGS,
    ...(model ? ["--model", model] : []),
  ];
}

/** 모델 목록은 `agy models` 한 번이다. 세션도 턴도 열지 않는다. */
export async function listAntigravityBackgroundModels(): Promise<RuntimeModel[]> {
  const r = await runAntigravityCli(["models"], config.distillTimeoutMs, "agy models 시간 초과");
  if (r.code !== 0) throw new Error(`agy models가 실패했다(종료 코드 ${r.code ?? "-"})`);
  return parseAntigravityModelsOutput(r.stdout);
}

/**
 * 옵션이 없을 때 쓸 모델을 공통 고르기로 정한다. 못 고르면 undefined — 호출자는 운영자 고정값, 없으면
 * `--model` 없이 계정 기본 모델로 진행한다.
 */
async function autoPickOpts(): Promise<DistillOptions> {
  try {
    const models = await listAntigravityBackgroundModels();
    const names = new Set(models.map((m) => m.value));
    const picked = await resolveAndApply(
      "antigravity",
      models,
      async (m) => { if (!names.has(m)) throw classifyError(new UnknownModelNameError(m), "external_environment"); },
      (p) => runAntigravityDistill(p, "", { use: "account_default" }),
      (model, p) => runAntigravityDistill(p, "", { use: "explicit", model }),
    );
    return picked ? { use: "explicit", model: picked } : undefined;
  } catch (e) {
    void reportError(e, { component: "providers", operation: "provider.antigravity.distill_pick", severity: "warning" });
    console.error("[aether] Antigravity 배경 작업 모델 고르기 실패 — 계정 기본 모델로 진행한다:", e);
    return undefined;
  }
}

export async function runAntigravityDistill(prompt: string, _cwd: string, opts?: DistillOptions): Promise<string> {
  if (opts === undefined) opts = await autoPickOpts();
  const o = await runAntigravityDistillObserved(prompt, opts);
  if (o.toolAttempts.length || o.killedForIsolation) {
    void reportError(new Error("배경 작업 도구 격리 실패"), { component: "provider", operation: "provider.distill.isolation", provider: "antigravity" });
    console.error("[aether] ⚠️ Antigravity 배경 작업의 도구 격리가 깨졌다 — 즉시 확인 필요:", JSON.stringify({ toolAttempts: o.toolAttempts }));
    throw new Error(st("notice.distill.isolationBroken"));
  }
  // 명시한 칸이 거부되면 다른 모델로 넘어가지 않고 그대로 알린다(측정하려는 칸이 조용히 바뀌면 안 된다).
  if (o.unknownModel && opts?.use === "explicit") throw classifyError(new UnknownModelNameError(opts.model), "external_environment");
  if (o.exitCode !== 0 || o.status !== "SUCCESS") {
    throw new Error(st("notice.antigravity.distillFailed", { detail: o.error?.split("\n")[0]?.slice(0, 200) || `code ${o.exitCode ?? "-"}` }));
  }
  if (!o.text.trim()) throw new Error(st("notice.antigravity.distillEmpty"));
  return o.text;
}

export async function runAntigravityDistillObserved(prompt: string, opts?: DistillOptions): Promise<DistillObservation> {
  // 부모나 사용자 폴더의 git 루트·설정이 섞이지 않게 시스템 임시 폴더 아래에 빈 작업 폴더를 만든다.
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX));
  let proc: ReturnType<typeof spawnAntigravityCli> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    fs.mkdirSync(path.join(workDir, ".agents"));
    fs.writeFileSync(path.join(workDir, ".agents", "hooks.json"), DISTILL_HOOKS, { mode: 0o600 });
    proc = spawnAntigravityCli(distillArgv(distillChoice(opts), config.distillTimeoutMs), { cwd: workDir, stdin: "pipe" });
    const child = proc;

    const toolAttempts: string[] = [];
    /** 도구 단계별 마지막 상태. 성공으로 끝났는데 ERROR(거절)로 끝나지 않은 도구가 있으면 격리가 깨진 것이다. */
    const toolStates = new Map<string, { state: string; name: string }>();
    let killedForIsolation = false;
    let result: Record<string, unknown> | null = null;
    let stdoutBuf = "";
    let stderr = "";
    let timedOut = false;
    let overflowed = false;
    let exited: { code: number | null } | null = null;
    let settle: (code: number | null) => void = () => {};
    const killNow = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* 이미 끝났으면 무해 */
      }
      // 프로세스가 이미 끝났는데 손자가 출력 파이프를 쥐고 있으면 close가 오지 않는다. 우리가 죽이기로 한 순간 끝난 것으로 본다.
      if (exited) settle(exited.code);
    };
    const onLine = (line: string) => {
      if (!line.trim()) return;
      let j: unknown;
      try {
        j = JSON.parse(line);
      } catch {
        return; // JSON이 아닌 줄(경고 등)은 사건이 아니다.
      }
      const tool = toolStepOf(j);
      if (tool) toolStates.set(tool.key, { state: tool.state, name: tool.name });
      const violation = isolationViolation(j);
      if (violation && !killedForIsolation) {
        killedForIsolation = true;
        toolAttempts.push(violation);
        killNow();
        return;
      }
      const o = asRecord(j);
      if (o?.event === "result") result = asRecord(o.result) ?? o;
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => {
      stdoutBuf += d;
      // 줄바꿈 없이 계속 쌓이는 출력이 메모리를 채우지 않게 상한에서 끊는다.
      if (stdoutBuf.length > MAX_DISTILL_OUTPUT_CHARS) {
        overflowed = true;
        stdoutBuf = "";
        killNow();
        return;
      }
      for (let nl = stdoutBuf.indexOf("\n"); nl >= 0; nl = stdoutBuf.indexOf("\n")) {
        onLine(stdoutBuf.slice(0, nl));
        stdoutBuf = stdoutBuf.slice(nl + 1);
      }
    });
    child.stderr?.on("data", (d: string) => {
      stderr = (stderr + d).slice(-8 * 1024);
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify({ event: "user", message: { content: prompt } }) + "\n");

    const exit = new Promise<number | null>((resolve, reject) => {
      settle = resolve;
      child.on("error", reject);
      // 정상 종료는 출력이 다 비워지는 close까지 기다린다. 우리가 죽인 경우(격리 위반·시간 초과·출력 상한)만 exit에서 끝낸다.
      child.on("close", (code) => resolve(code));
      child.on("exit", (code) => {
        exited = { code };
        if (killedForIsolation || timedOut || overflowed) resolve(code);
      });
    });
    timer = setTimeout(() => {
      timedOut = true;
      console.error(`[aether] Antigravity 배경 작업이 ${config.distillTimeoutMs}ms를 넘겨 중단한다`);
      killNow();
    }, config.distillTimeoutMs);
    timer.unref?.();

    let code: number | null;
    try {
      code = await exit;
    } catch {
      throw timedOut ? classifyError(new Error(st("notice.antigravity.distillTimeout", { ms: String(config.distillTimeoutMs) })), "external_environment") : new Error(st("notice.antigravity.distillProcessGone"));
    }
    if (overflowed) throw new Error(st("notice.distill.outputTooLarge"));
    if (stdoutBuf.trim()) onLine(stdoutBuf);
    if (timedOut) throw classifyError(new Error(st("notice.antigravity.distillTimeout", { ms: String(config.distillTimeoutMs) })), "external_environment");
    if (code === null && !killedForIsolation) throw new Error(st("notice.antigravity.distillProcessGone"));
    const r = result as Record<string, unknown> | null;
    if (!killedForIsolation && r?.status === "SUCCESS") {
      for (const t of toolStates.values()) if (t.state !== "ERROR") toolAttempts.push(t.name);
    }
    const error = typeof r?.error === "string" ? r.error : undefined;
    return {
      text: typeof r?.response === "string" ? r.response.trim() : "",
      toolAttempts,
      exitCode: code,
      status: typeof r?.status === "string" ? r.status : null,
      ...(error ? { error } : {}),
      unknownModel: code !== 0 && UNKNOWN_MODEL_RE.test(`${error ?? ""}\n${stderr}`),
      killedForIsolation,
    };
  } finally {
    if (timer) clearTimeout(timer);
    try {
      proc?.kill("SIGKILL");
    } catch {
      /* 이미 끝났으면 무해 */
    }
    removeTempDir(workDir);
  }
}

function removeTempDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch (e) {
    void reportError(e, { component: "providers", operation: "provider.antigravity.temp_remove" });
    console.error("[aether] 배경 작업 임시 폴더가 남았다(다음 부팅에 정리된다):", dir, e);
  }
}

/** 부팅 때 지난 실행이 남긴 임시 폴더를 지운다. */
export function purgeOrphanAntigravityDistillDirs(): void {
  const tmp = os.tmpdir();
  try {
    for (const name of fs.readdirSync(tmp)) {
      if (!name.startsWith(TEMP_PREFIX)) continue;
      try {
        fs.rmSync(path.join(tmp, name), { recursive: true, force: true });
      } catch {
        /* 다른 프로세스가 쓰는 중이면 건너뛴다 */
      }
    }
  } catch (e) {
    void reportError(e, { component: "providers", operation: "provider.antigravity.temp_cleanup" });
    console.error("[aether] Antigravity 배경 작업 임시 폴더 청소 실패:", e);
  }
}
