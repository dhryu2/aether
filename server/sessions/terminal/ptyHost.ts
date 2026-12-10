/**
 * 가상 터미널(PTY) 실행부 — 프로그램을 PTY에 띄우고, 입출력과 종료 정리를 맡는다.
 *
 * provider를 모른다. 요청과 사건을 JSON 메시지로 주고받는 얇은 면이라, 나중에 보조 프로세스로 옮길 때
 * 같은 메시지를 소켓에 그대로 실을 수 있다. 입출력 바이트는 로그·오류 보고에 남기지 않는다.
 * 이 파일은 process.env를 읽지 않는다. 자식 환경은 호출자가 준 값과 아래 고정값뿐이다.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

export type PtySpawn = { id: string; file: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; cols: number; rows: number };
export type PtyHostRequest =
  | ({ op: "spawn" } & PtySpawn)
  | { op: "write"; id: string; data: string }
  | { op: "resize"; id: string; cols: number; rows: number }
  | { op: "pause"; id: string }
  | { op: "resume"; id: string }
  | { op: "kill"; id: string; mode: "user" | "shutdown" };
export type PtyHostEvent =
  | { ev: "spawned"; id: string; pid: number; token: string; startedAt: number }
  | { ev: "data"; id: string; data: string }
  | { ev: "exit"; id: string; code: number | null; signal: number | null } // 자손 정리까지 끝난 뒤 한 번
  | { ev: "error"; id: string; code: "unavailable" | "spawn_failed"; message: string };
export interface PtyHost {
  send(req: PtyHostRequest): void;
  onEvent(fn: (e: PtyHostEvent) => void): () => void;
}
export type ProcInfo = { pid: number; pgid: number; startedAt: number; hasToken: (token: string) => boolean };
export type ProcessTable = { list(): Promise<ProcInfo[]>; kill(pid: number, sig: NodeJS.Signals): void };

export const PTY_KILL = { userHupMs: 2000, userTermMs: 1000, shutdownHupMs: 2000, shutdownCapMs: 2500, pollMs: 100 } as const;

const TOKEN_ENV = "AETHER_TERMINAL_TOKEN";

type PtyProcess = {
  pid: number;
  onData(fn: (d: string) => void): void;
  onExit(fn: (e: { exitCode: number; signal?: number }) => void): void;
  write(d: string): void;
  resize(c: number, r: number): void;
  pause(): void;
  resume(): void;
  kill(sig?: string): void;
};
type PtyModule = { spawn(file: string, args: string[], opt: Record<string, unknown>): PtyProcess };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** ps 한 줄: pid pgid lstart(영문 5칸) command. LC_ALL=C라 날짜가 영문으로 온다. */
const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/;

/** 맥은 `-E`로 환경 변수까지 command 칸에 붙는다. 단 /bin/sh·sleep 같은 시스템 프로그램의 환경은 안 보인다. */
function defaultProcessTable(platform: NodeJS.Platform): ProcessTable {
  return {
    list: () =>
      new Promise((resolve) => {
        const flags = platform === "darwin" ? "-axE" : "-ax";
        execFile(
          "ps",
          [flags, "-o", "pid=,pgid=,lstart=,command="],
          { env: { LC_ALL: "C", PATH: "/bin:/usr/bin" }, maxBuffer: 64 * 1024 * 1024 },
          (err, stdout) => {
            if (err) return resolve([]);
            const out: ProcInfo[] = [];
            for (const line of String(stdout).split("\n")) {
              const m = PS_LINE.exec(line);
              if (!m) continue;
              const cmd = m[4];
              out.push({ pid: Number(m[1]), pgid: Number(m[2]), startedAt: Date.parse(m[3]), hasToken: (t) => cmd.includes(`${TOKEN_ENV}=${t}`) });
            }
            resolve(out);
          },
        );
      }),
    kill(pid, sig) {
      try {
        process.kill(pid, sig);
      } catch {
        /* 이미 없다 */
      }
    },
  };
}

/** 정리 대상 = 표지가 보이는 프로세스 ∪ 그룹 번호가 TUI pid인 프로세스. */
async function targetsOf(procs: ProcessTable, pid: number, token: string): Promise<number[]> {
  return (await procs.list()).filter((p) => p.hasToken(token) || p.pgid === pid).map((p) => p.pid);
}

/** 종료 사다리. user = HUP → TERM → KILL, shutdown = HUP → KILL. TUI에 종료 키는 쓰지 않는다. */
async function killLadder(procs: ProcessTable, pid: number, token: string, mode: "user" | "shutdown"): Promise<void> {
  let targets = await targetsOf(procs, pid, token);
  if (!targets.length) return;
  const sendAll = (ts: number[], sig: NodeJS.Signals) => ts.forEach((p) => procs.kill(p, sig));
  const waitGone = async (ms: number): Promise<number[]> => {
    const end = Date.now() + ms;
    let left = targets;
    while (Date.now() < end) {
      await sleep(PTY_KILL.pollMs);
      left = await targetsOf(procs, pid, token);
      if (!left.length) break;
    }
    return left;
  };
  sendAll(targets, "SIGHUP");
  sendAll(targets, "SIGCONT"); // 멈춘 프로세스도 HUP을 받게 한다
  targets = await waitGone(mode === "user" ? PTY_KILL.userHupMs : PTY_KILL.shutdownHupMs);
  if (!targets.length) return;
  if (mode === "user") {
    sendAll(targets, "SIGTERM");
    targets = await waitGone(PTY_KILL.userTermMs);
    if (!targets.length) return;
  }
  sendAll(targets, "SIGKILL");
}

/** node-pty prebuilt spawn-helper가 npm 추출 때 실행 비트를 잃는 경우를 첫 사용 전에 한 번 고친다. */
function ensureSpawnHelperExecutable(): void {
  try {
    const pkgDir = path.dirname(createRequire(import.meta.url).resolve("node-pty/package.json"));
    const candidates = [path.join(pkgDir, "build", "Release", "spawn-helper")];
    const prebuilds = path.join(pkgDir, "prebuilds");
    if (fs.existsSync(prebuilds)) for (const d of fs.readdirSync(prebuilds)) candidates.push(path.join(prebuilds, d, "spawn-helper"));
    for (const h of candidates) {
      try {
        if (fs.existsSync(h) && !(fs.statSync(h).mode & 0o111)) fs.chmodSync(h, 0o755);
      } catch {
        /* 파일마다 무시 */
      }
    }
  } catch {
    /* 못 찾으면 spawn 쪽에서 실패로 드러난다 */
  }
}

async function defaultLoadPty(): Promise<unknown> {
  ensureSpawnHelperExecutable();
  return import("node-pty");
}

type Live = { pty: PtyProcess; token: string; ladder?: Promise<void> };

export function createPtyHost(deps: { loadPty?: () => Promise<unknown>; procs?: ProcessTable; platform?: NodeJS.Platform } = {}): PtyHost {
  const platform = deps.platform ?? process.platform;
  const procs = deps.procs ?? defaultProcessTable(platform);
  const loadPty = deps.loadPty ?? defaultLoadPty;
  const listeners = new Set<(e: PtyHostEvent) => void>();
  const live = new Map<string, Live>();
  let ptyP: Promise<PtyModule | null> | undefined;
  let chain: Promise<void> = Promise.resolve(); // 요청은 받은 순서대로 처리한다

  const emit = (e: PtyHostEvent) => {
    for (const fn of [...listeners]) {
      try {
        fn(e);
      } catch {
        /* 구독자 오류가 실행부를 멈추지 않는다 */
      }
    }
  };
  const getPty = () =>
    (ptyP ??= loadPty().then(
      (m) => ((m as { default?: PtyModule }).default ?? (m as PtyModule)),
      (e) => {
        console.warn("[aether] node-pty를 불러오지 못했다. 터미널 뷰를 쓸 수 없다:", e instanceof Error ? e.message : String(e));
        return null;
      },
    ));

  // shortcut: 윈도우는 자손 정리 없이 pty.kill()만 한다, 윈도우 지원을 정할 때 보강
  const cleanup = (id: string, l: Live, mode: "user" | "shutdown") =>
    (l.ladder ??= platform === "win32" ? Promise.resolve(void l.pty.kill()) : killLadder(procs, l.pty.pid, l.token, mode));

  async function spawn(req: PtySpawn) {
    const pty = await getPty();
    if (!pty) return emit({ ev: "error", id: req.id, code: "unavailable", message: "node-pty를 쓸 수 없다" });
    const token = randomUUID();
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.env)) if (v !== undefined) env[k] = v;
    Object.assign(env, { TERM: "xterm-256color", COLORTERM: "truecolor", [TOKEN_ENV]: token });
    if (!env.LANG) env.LANG = "en_US.UTF-8";
    let p: PtyProcess;
    try {
      p = pty.spawn(req.file, req.args, { cwd: req.cwd, cols: req.cols, rows: req.rows, env, name: "xterm-256color" });
    } catch (e) {
      return emit({ ev: "error", id: req.id, code: "spawn_failed", message: e instanceof Error ? e.message : String(e) });
    }
    const l: Live = { pty: p, token };
    live.set(req.id, l);
    emit({ ev: "spawned", id: req.id, pid: p.pid, token, startedAt: Date.now() });
    p.onData((data) => emit({ ev: "data", id: req.id, data }));
    p.onExit(({ exitCode, signal }) => {
      // PTY가 스스로 끝나도 남은 자손(MCP용 프로세스 등)을 같은 사다리로 정리한 뒤 알린다.
      void cleanup(req.id, l, "user").then(() => {
        live.delete(req.id);
        emit({ ev: "exit", id: req.id, code: exitCode ?? null, signal: signal ? signal : null });
      });
    });
  }

  function handle(req: PtyHostRequest) {
    if (req.op === "spawn") return spawn(req);
    const l = live.get(req.id);
    if (!l) return;
    try {
      if (req.op === "write") l.pty.write(req.data);
      else if (req.op === "resize") l.pty.resize(req.cols, req.rows);
      else if (req.op === "pause") l.pty.pause();
      else if (req.op === "resume") l.pty.resume();
      else void cleanup(req.id, l, req.mode);
    } catch {
      /* 이미 끝난 PTY에 쓴 경우 */
    }
  }

  return {
    send(req) {
      chain = chain.then(() => handle(req)).catch(() => {});
    },
    onEvent(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

let singleton: PtyHost | undefined;
export function getPtyHost(): PtyHost {
  return (singleton ??= createPtyHost());
}

/** 부팅 때 지난 서버가 남긴 자손을 바로 끈다. pid가 재사용돼 남의 프로세스를 끄지 않도록 표지나 시간창을 본다. */
export async function sweepOrphans(
  rec: { pid: number; token: string; startedAt: number },
  serverStartedAt: number,
  procs: ProcessTable = defaultProcessTable(process.platform),
): Promise<number> {
  const all = await procs.list();
  const group = all.filter((p) => p.pgid === rec.pid);
  const groupOk = group.some((p) => p.hasToken(rec.token) || (p.startedAt >= rec.startedAt - 1000 && p.startedAt <= serverStartedAt));
  const hit = new Set(all.filter((p) => p.hasToken(rec.token)).map((p) => p.pid));
  if (groupOk) for (const p of group) hit.add(p.pid);
  for (const pid of hit) procs.kill(pid, "SIGKILL");
  return hit.size;
}
