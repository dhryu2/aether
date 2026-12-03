/**
 * agy acp 프로세스 1개와 그 위의 JSON-RPC 2.0 통신.
 *
 * 세션 지식은 없다. 손구현이며 공식 ACP SDK를 넣지 않는다. stdin을 닫으면 agy가 정상 종료한다.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { config } from "../../config";
import { classifyError } from "../../observability/event";
import { reportError } from "../../observability/report";
import { failuresFor } from "../failureTracking";
import { resolveLaunch } from "../installed";
import { modelEnv } from "../modelEnv";
import { resolveAntigravityBin } from "./env";

const STDERR_KEEP = 8 * 1024;

export type JsonRpcId = number | string;

export const ANTIGRAVITY_CLIENT_INFO = { name: "aether", title: "Aether", version: "0.1.0" };

/** 질문 폼(elicitation)을 받겠다고 알린다. 파일·터미널은 agy 자체 도구를 쓰므로 끈다. */
export const ANTIGRAVITY_CLIENT_CAPABILITIES = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
  elicitation: { form: {} },
};

export class AntigravityRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "AntigravityRpcError";
  }
}

export type AntigravityNotification = { method: string; params: unknown };
export type AntigravityServerRequest = { method: string; params: unknown; id: JsonRpcId };
export type AntigravityExitInfo = { code: number | null; signal: NodeJS.Signals | null; stderr: string };

export type AntigravityStdioOptions = {
  /** `agy` 뒤에 붙는 인자. runtime이 `antigravityAcpArgs()`로 조립한다. */
  args: readonly string[];
  env?: NodeJS.ProcessEnv;
  onNotification: (n: AntigravityNotification) => void;
  onServerRequest: (r: AntigravityServerRequest) => Promise<unknown>;
  onExit: (info: AntigravityExitInfo) => void;
};

type Pending = {
  method: string;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
};

export class AntigravityStdio {
  private readonly proc: ChildProcessWithoutNullStreams;
  private readonly opts: AntigravityStdioOptions;
  private readonly pending = new Map<JsonRpcId, Pending>();
  private readonly decoder = new StringDecoder("utf8");
  private nextId = 1;
  private stdoutBuf = "";
  private skipping = false;
  private stderrBuf = "";
  private finished = false;
  private exitInfo: AntigravityExitInfo | null = null;
  private closePromise: Promise<AntigravityExitInfo> | null = null;
  private readonly onFinish: Array<(info: AntigravityExitInfo) => void> = [];
  private droppedLines = 0;

  constructor(opts: AntigravityStdioOptions) {
    this.opts = opts;
    const launch = resolveLaunch(resolveAntigravityBin());
    this.proc = spawn(launch.command, [...launch.args, ...opts.args], {
      stdio: ["pipe", "pipe", "pipe"],
      env: opts.env ?? modelEnv(),
    }) as ChildProcessWithoutNullStreams;

    this.proc.stdout.on("data", (chunk: Buffer) => this.onStdout(chunk));
    this.proc.stderr.on("data", (chunk: Buffer) => this.onStderr(chunk));
    this.proc.stdin.on("error", () => {});
    this.proc.on("error", (e) => this.finish(null, null, `프로세스 오류: ${String(e)}`));
    this.proc.on("exit", (code, signal) => this.finish(code, signal));
    this.proc.on("close", (code, signal) => this.finish(code, signal));
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs = config.antigravityRequestTimeoutMs): Promise<T> {
    if (this.finished) {
      return Promise.reject(new Error(`agy가 이미 종료돼 요청을 보낼 수 없다(${method})${this.exitDetail()}`));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const p: Pending = { method, resolve: resolve as (v: unknown) => void, reject };
      if (timeoutMs > 0) {
        p.timer = setTimeout(() => {
          if (this.pending.delete(id)) reject(classifyError(new Error(`agy 응답 시간 초과(${method}, ${timeoutMs}ms)`), "external_environment"));
        }, timeoutMs);
        p.timer.unref?.();
      }
      this.pending.set(id, p);
      if (!this.send({ jsonrpc: "2.0", id, method, params })) {
        this.pending.delete(id);
        if (p.timer) clearTimeout(p.timer);
        reject(new Error(`agy로 요청을 보내지 못했다(${method})${this.exitDetail()}`));
      }
    });
  }

  notify(method: string, params?: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  /** stdin을 닫아 정상 종료를 기다리고, 유예가 지나면 강제 종료한다. */
  close(): Promise<AntigravityExitInfo> {
    if (this.closePromise) return this.closePromise;
    this.closePromise = new Promise<AntigravityExitInfo>((resolve) => {
      if (this.finished && this.exitInfo) return resolve(this.exitInfo);
      const kill = setTimeout(() => {
        try {
          this.proc.kill("SIGKILL");
        } catch {
          /* 이미 죽었으면 무해 */
        }
      }, config.antigravityShutdownGraceMs);
      kill.unref?.();
      this.onFinish.push((info) => {
        clearTimeout(kill);
        resolve(info);
      });
      try {
        this.proc.stdin.end();
      } catch {
        /* 이미 닫혔으면 무해 */
      }
      try {
        this.proc.kill("SIGTERM");
      } catch {
        /* 이미 죽었으면 무해 */
      }
    });
    return this.closePromise;
  }

  private exitDetail(): string {
    const s = this.exitInfo?.stderr?.trim();
    return s ? `: ${s.slice(-500)}` : "";
  }

  private send(obj: unknown): boolean {
    if (this.finished) return false;
    try {
      this.proc.stdin.write(JSON.stringify(obj) + "\n");
      failuresFor(this).clear("provider.transport.send");
      return true;
    } catch (error) {
      failuresFor(this).report(error, { component: "providers", operation: "provider.transport.send", severity: "error" });
      return false;
    }
  }

  private onStderr(chunk: Buffer) {
    this.stderrBuf = (this.stderrBuf + chunk.toString("utf8")).slice(-STDERR_KEEP);
  }

  private onStdout(chunk: Buffer) {
    let s = this.decoder.write(chunk);
    if (this.skipping) {
      const nl = s.indexOf("\n");
      if (nl < 0) return;
      this.skipping = false;
      s = s.slice(nl + 1);
    }
    this.stdoutBuf += s;
    for (;;) {
      const nl = this.stdoutBuf.indexOf("\n");
      if (nl < 0) break;
      const line = this.stdoutBuf.slice(0, nl);
      this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
      this.handleLine(line);
    }
    if (this.stdoutBuf.length > config.antigravityMaxLineBytes) {
      this.skipping = true;
      this.stdoutBuf = "";
      this.droppedLines++;
      // 같은 통신선에서 반복되는 손실은 콘솔의 누계로 남기고 수집은 최초 한 번만 한다.
      if (this.droppedLines === 1) void reportError(new Error("출력 한 줄이 상한을 넘어 프로토콜 데이터 유실"), {
        component: "provider", operation: "provider.output.drop", severity: "warning", provider: "antigravity",
      });
      console.error(`[aether] agy 출력 한 줄이 상한(${config.antigravityMaxLineBytes}바이트)을 넘어 버렸다 — 이벤트 ${this.droppedLines}건 유실.`);
    }
  }

  private handleLine(line: string) {
    if (!line.trim()) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
      failuresFor(this).clear("provider.message.parse");
    } catch (error) {
      failuresFor(this).report(error, { component: "providers", operation: "provider.message.parse", severity: "warning" });
      return;
    }
    if (!msg || typeof msg !== "object") return;
    const hasId = msg.id !== undefined && msg.id !== null;
    const isResponse = "result" in msg || "error" in msg;
    if (hasId && isResponse) return this.settle(msg.id as JsonRpcId, msg);
    if (hasId && typeof msg.method === "string") return void this.dispatchServerRequest(msg.method, msg.params, msg.id as JsonRpcId);
    if (typeof msg.method === "string") {
      // 알림 처리기의 예외가 표준출력 콜백을 넘어 허브 전체를 끝내지 않게 그 알림 하나만 버린다.
      try {
        this.opts.onNotification({ method: msg.method, params: msg.params });
      } catch (e) {
        failuresFor(this).report(e, { component: "providers", operation: "provider.notification.dispatch", severity: "error" });
      }
      return;
    }
  }

  private settle(id: JsonRpcId, msg: Record<string, unknown>) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    if (p.timer) clearTimeout(p.timer);
    const err = msg.error as { code?: number; message?: string; data?: unknown } | undefined;
    if (err) p.reject(new AntigravityRpcError(err.code ?? -32603, err.message ?? `agy 오류(${p.method})`, err.data));
    else p.resolve(msg.result);
  }

  private async dispatchServerRequest(method: string, params: unknown, id: JsonRpcId) {
    try {
      const result = await this.opts.onServerRequest({ method, params, id });
      failuresFor(this).clear("provider.request.dispatch");
      this.send({ jsonrpc: "2.0", id, result: result ?? {} });
    } catch (e) {
      const message = String((e as Error)?.message ?? e);
      const code = /method not found|처리하지 않는 요청/i.test(message) ? -32601 : -32603;
      if (code !== -32601) failuresFor(this).report(e, { component: "providers", operation: "provider.request.dispatch", severity: "error" });
      this.send({ jsonrpc: "2.0", id, error: { code, message } });
    }
  }

  private finish(code: number | null, signal: NodeJS.Signals | null, extraStderr?: string) {
    if (this.finished) return;
    this.finished = true;
    if (extraStderr) this.stderrBuf = (this.stderrBuf + extraStderr).slice(-STDERR_KEEP);
    const info: AntigravityExitInfo = { code, signal, stderr: this.stderrBuf };
    this.exitInfo = info;
    const detail = info.stderr.trim() ? `: ${info.stderr.trim().slice(-500)}` : "";
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new Error(`agy 종료로 요청이 실패했다(${p.method}, code=${code ?? "-"} signal=${signal ?? "-"})${detail}`));
    }
    this.pending.clear();
    for (const fn of this.onFinish.splice(0)) fn(info);
    this.opts.onExit(info);
  }
}
