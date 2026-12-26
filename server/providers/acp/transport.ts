/**
 * 외부 ACP 에이전트 프로세스 1개와 그 위의 JSON-RPC 2.0(줄 단위) 통신. 세션 지식은 없다.
 * 셸을 거치지 않는다. 환경은 항상 `modelEnv()`를 지나 Aether의 비밀값이 넘어가지 않는다.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { CustomAcpAgent } from "../../../shared/http";
import { classifyError } from "../../observability/event";
import { st } from "../../i18n";
import { failuresFor } from "../failureTracking";
import { findOnPath, resolveLaunch } from "../installed";
import { modelEnv } from "../modelEnv";

const STDERR_KEEP = 8 * 1024;
const MAX_LINE_CHARS = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 120_000;
const SHUTDOWN_GRACE_MS = 3000;
const PROTOCOL_VERSION = 1;
const WIN = process.platform === "win32";
const AUTH_REQUIRED = -32000;

export type AcpHandlers = {
  onUpdate: (update: Record<string, unknown>) => void;
  onRequest: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  onExit?: (detail: string) => void;
};

export class AcpRpcError extends Error {}

export const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** 띄울 프로그램과 그 앞에 붙는 인자. PATH에서 못 찾으면 던진다(작업 폴더의 같은 이름 파일을 실행하지 않게 이름 그대로 넘기지 않는다). */
export function acpLaunch(agent: CustomAcpAgent): { command: string; args: string[] } {
  const bin = path.isAbsolute(agent.command) ? agent.command : findOnPath(agent.command);
  if (!bin) throw classifyError(new Error(st("notice.acp.notInstalled", { name: agent.displayName, command: agent.command })), "external_environment");
  return resolveLaunch(bin);
}

type Pending = { method: string; resolve: (v: unknown) => void; reject: (e: Error) => void; timer?: ReturnType<typeof setTimeout> };

export class AcpStdio {
  private readonly proc: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private readonly decoder = new StringDecoder("utf8");
  private nextId = 1;
  private buf = "";
  private skipping = false;
  private stderr = "";
  private finished = false;
  private onClosed: Array<() => void> = [];

  constructor(private readonly agent: CustomAcpAgent, cwd: string, private readonly handlers: AcpHandlers) {
    const launch = acpLaunch(agent);
    this.proc = spawn(launch.command, [...launch.args, ...agent.args], { stdio: ["pipe", "pipe", "pipe"], env: modelEnv(), cwd, shell: false, windowsHide: true, detached: !WIN });
    this.proc.stdout.on("data", (chunk: Buffer) => this.onStdout(chunk));
    this.proc.stderr.on("data", (chunk: Buffer) => (this.stderr = (this.stderr + chunk.toString("utf8")).slice(-STDERR_KEEP)));
    this.proc.stdin.on("error", () => {});
    this.proc.on("error", (e) => this.finish(String(e.message)));
    this.proc.on("exit", (code, signal) => {
      this.sweepGroup();
      this.finish(`code=${code ?? "-"} signal=${signal ?? "-"}`);
    });
  }

  /** initialize까지 마치고 에이전트가 알린 능력을 돌려준다. */
  async initialize(): Promise<Record<string, unknown>> {
    const init = await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientInfo: { name: "aether", title: "Aether", version: "0.1.0" },
      // 파일과 명령은 에이전트가 자기 도구로 다룬다. 대신 해 주겠다고 알리지 않는다.
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    if (rec(init)?.protocolVersion !== PROTOCOL_VERSION) throw classifyError(new Error(st("notice.acp.versionMismatch", { name: this.agent.displayName })), "external_environment");
    return rec(rec(init)?.agentCapabilities) ?? {};
  }

  /** timeoutMs가 0이면 기다리는 시간에 상한이 없다(턴 전체를 기다리는 요청). */
  request(method: string, params: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
    if (this.finished) return Promise.reject(new Error(this.goneText()));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const p: Pending = { method, resolve, reject };
      if (timeoutMs > 0) {
        p.timer = setTimeout(() => {
          if (this.pending.delete(id)) reject(classifyError(new Error(st("notice.acp.timeout", { name: this.agent.displayName, method })), "external_environment"));
        }, timeoutMs);
        p.timer.unref?.();
      }
      this.pending.set(id, p);
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  kill(): void {
    this.signal("SIGKILL");
  }

  /** 실행 스크립트로 띄운 에이전트까지 닿도록 묶음 전체에 보낸다. */
  private signal(sig: NodeJS.Signals): void {
    try {
      if (!WIN && this.proc.pid) process.kill(-this.proc.pid, sig);
      else this.proc.kill(sig);
    } catch {
      /* 이미 끝났으면 무해 */
    }
  }

  /** 띄운 프로그램이 먼저 끝나고 그 자식만 남았으면 마저 끝낸다. 남은 것이 없으면 아무 일도 없다. */
  private sweepGroup(): void {
    if (WIN) return; // 윈도우에는 묶음 신호가 없고, 끝난 pid에 보낼 것도 없다
    this.signal("SIGTERM");
    setTimeout(() => this.signal("SIGKILL"), SHUTDOWN_GRACE_MS).unref();
  }

  /** stdin을 닫아 정상 종료를 기다리고, 유예가 지나면 강제 종료한다. 여러 번 불러도 된다. */
  close(): Promise<void> {
    if (this.finished) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.kill(), SHUTDOWN_GRACE_MS);
      timer.unref?.();
      this.onClosed.push(() => {
        clearTimeout(timer);
        resolve();
      });
      this.proc.stdin.end();
      this.signal("SIGTERM");
    });
  }

  private goneText(detail?: string): string {
    const tail = this.stderr.trim().slice(-500);
    return st("notice.acp.exited", { name: this.agent.displayName, detail: [detail, tail].filter(Boolean).join(": ") || "-" });
  }

  private send(message: unknown): void {
    if (!this.finished) this.proc.stdin.write(JSON.stringify(message) + "\n");
  }

  private onStdout(chunk: Buffer): void {
    let s = this.decoder.write(chunk);
    if (this.skipping) {
      const nl = s.indexOf("\n");
      if (nl < 0) return;
      this.skipping = false;
      s = s.slice(nl + 1);
    }
    this.buf += s;
    for (let nl = this.buf.indexOf("\n"); nl >= 0; nl = this.buf.indexOf("\n")) {
      const line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 1);
      if (line.trim()) this.onLine(line);
    }
    if (this.buf.length > MAX_LINE_CHARS) {
      this.buf = "";
      this.skipping = true;
      failuresFor(this).report(new Error("출력 한 줄이 상한을 넘어 버렸다"), { component: "provider", operation: "provider.output.drop", severity: "warning", provider: this.agent.id });
    }
  }

  private onLine(line: string): void {
    let msg: Record<string, unknown> | null;
    try {
      msg = rec(JSON.parse(line));
    } catch (error) {
      failuresFor(this).report(error, { component: "providers", operation: "provider.message.parse", severity: "warning", provider: this.agent.id });
      return;
    }
    if (!msg) return;
    if (typeof msg.method === "string") {
      if (msg.id !== undefined && msg.id !== null) void this.answer(msg.method, msg.params, msg.id);
      else if (msg.method === "session/update") this.dispatchUpdate(msg.params);
      return;
    }
    const p = this.pending.get(msg.id as number);
    if (!p) return;
    this.pending.delete(msg.id as number);
    clearTimeout(p.timer);
    const err = rec(msg.error);
    if (!err) return p.resolve(msg.result);
    const detail = typeof err.message === "string" ? err.message : p.method;
    p.reject(new AcpRpcError(err.code === AUTH_REQUIRED ? st("notice.acp.authRequired", { name: this.agent.displayName, detail }) : detail));
  }

  /** 알림 처리기의 예외가 표준출력 콜백을 넘어 서버를 끝내지 않게 그 알림 하나만 버린다. */
  private dispatchUpdate(params: unknown): void {
    try {
      const update = rec(rec(params)?.update);
      if (update) this.handlers.onUpdate(update);
    } catch (error) {
      failuresFor(this).report(error, { component: "providers", operation: "provider.notification.dispatch", severity: "error", provider: this.agent.id });
    }
  }

  private async answer(method: string, params: unknown, id: unknown): Promise<void> {
    if (method !== "session/request_permission") return this.send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
    try {
      this.send({ jsonrpc: "2.0", id, result: await this.handlers.onRequest(method, rec(params) ?? {}) });
    } catch (error) {
      failuresFor(this).report(error, { component: "providers", operation: "provider.request.dispatch", severity: "error", provider: this.agent.id });
      this.send({ jsonrpc: "2.0", id, error: { code: -32603, message: "internal error" } });
    }
  }

  private finish(detail: string): void {
    if (this.finished) return;
    this.finished = true;
    const message = this.goneText(detail);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(message));
    }
    this.pending.clear();
    for (const fn of this.onClosed.splice(0)) fn();
    this.handlers.onExit?.(message);
  }
}
