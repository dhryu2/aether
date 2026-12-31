/**
 * 서버 터미널 — 서버 컴퓨터에 하나만 두는 OS 기본 셸 실행 관리자.
 *
 * 세션에 딸린 AI 터미널 뷰와 달리 대화 기록을 동기화하지 않고, 특정 AI 서비스의 로그인을 중계하지도 않는다.
 * 셸 경로·인자·시작 폴더는 요청으로 받지 않고 OS 기본 셸과 홈 폴더로 고정한다.
 * 보는 기기가 하나도 없는 상태가 일정 시간(기본 15분) 이어지면 자동으로 종료하고,
 * 종료될 때 AI 서비스들의 로그인 상태 캐시를 비운다.
 */
import fs from "node:fs";
import os from "node:os";
import { modelEnv } from "../../providers/modelEnv";
import { findOnPath } from "../../providers/installed";
import { invalidateAllProviderAuth } from "../../providers/registry";
import { getPtyHost, type PtyHost } from "./ptyHost";
import { TerminalRun } from "./terminalRun";

export const SERVER_TERMINAL_ID = "server-shell";
export const SERVER_TERMINAL_IDLE_MS = 15 * 60 * 1000;

export type ShellSpec = { file: string; args: string[] };

function isExecutableFile(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** OS 기본 대화형 셸. macOS·Linux는 로그인 셸로 PATH와 프로필을 읽고, Windows는 PowerShell을 우선한다. */
export function resolveOsShell(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): ShellSpec {
  if (platform === "win32") {
    const pwsh = findOnPath("pwsh", env);
    if (pwsh) return { file: pwsh, args: ["-NoLogo"] };
    const ps = findOnPath("powershell", env);
    if (ps) return { file: ps, args: ["-NoLogo"] };
    return { file: env.COMSPEC?.trim() || "cmd.exe", args: [] };
  }
  const cand = env.SHELL?.trim();
  if (cand && cand.startsWith("/") && isExecutableFile(cand)) {
    const base = cand.slice(cand.lastIndexOf("/") + 1);
    // 일반 POSIX sh는 `-l`을 받지 않거나 프로필 호환성이 다를 수 있어 인자 없이 띄운다.
    return { file: cand, args: base === "sh" ? [] : ["-l"] };
  }
  if (platform === "darwin" && isExecutableFile("/bin/zsh")) return { file: "/bin/zsh", args: ["-l"] };
  if (isExecutableFile("/bin/bash")) return { file: "/bin/bash", args: ["-l"] };
  return { file: "/bin/sh", args: [] };
}

function safeUsername(): string {
  try {
    return os.userInfo().username;
  } catch {
    return process.env.USER || process.env.USERNAME || "";
  }
}

export class ServerTerminalError extends Error {
  constructor(readonly code: "unavailable" | "launch_failed" | "transitioning", message?: string) {
    super(message ?? code);
  }
}

export type ServerTerminalStartInput = { clientId: string; cols: number; rows: number };

type Deps = {
  host: () => PtyHost;
  shell?: () => ShellSpec;
  cwd?: () => string;
  env?: () => NodeJS.ProcessEnv;
  idleMs?: number;
  onAfterExit?: () => void;
  hostname?: () => string;
  username?: () => string;
};

export class ServerTerminalManager {
  private run: TerminalRun | undefined;
  private starting: Promise<TerminalRun> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private shuttingDown = false;
  private readonly hostOf: () => PtyHost;
  private readonly shellOf: () => ShellSpec;
  private readonly cwdOf: () => string;
  private readonly envOf: () => NodeJS.ProcessEnv;
  private readonly idleMs: number;
  private readonly onAfterExit: () => void;
  private readonly hostnameOf: () => string;
  private readonly usernameOf: () => string;

  constructor(deps: Deps) {
    this.hostOf = deps.host;
    this.shellOf = deps.shell ?? (() => resolveOsShell());
    this.cwdOf = deps.cwd ?? (() => os.homedir());
    this.envOf = deps.env ?? (() => modelEnv());
    this.idleMs = deps.idleMs ?? SERVER_TERMINAL_IDLE_MS;
    this.onAfterExit = deps.onAfterExit ?? (() => {});
    this.hostnameOf = deps.hostname ?? (() => os.hostname());
    this.usernameOf = deps.username ?? safeUsername;
  }

  get isRunning(): boolean {
    return !!this.run;
  }

  currentRun(): TerminalRun | undefined {
    return this.run;
  }

  info(): { running: boolean; hostname: string; username: string; startedAt?: number } {
    return {
      running: !!this.run,
      hostname: this.hostnameOf(),
      username: this.usernameOf(),
      ...(this.run?.startedAt !== undefined ? { startedAt: this.run.startedAt } : {}),
    };
  }

  private clearIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private armIdle(target: TerminalRun) {
    this.clearIdle();
    if (this.run !== target || target.viewerCount > 0) return;
    if (this.idleMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.run !== target || target.viewerCount > 0) return;
      console.info("[aether] 서버 터미널 미연결 유휴 종료");
      void this.stop("user");
    }, this.idleMs);
    this.idleTimer.unref?.();
  }

  /**
   * 셸을 시작하거나 이미 열려 있으면 그대로 참여한다. 동시에 들어온 시작 요청은 셸 하나로 모은다.
   */
  async start(req: ServerTerminalStartInput, deviceId?: string): Promise<{ already: boolean; hostname: string; username: string; startedAt?: number }> {
    if (this.shuttingDown) throw new ServerTerminalError("transitioning");
    if (this.run) {
      this.run.join(deviceId);
      console.info(`[aether] 서버 터미널 참여 device=${deviceId ? deviceId.slice(0, 8) : "local"}`);
      return { already: true, hostname: this.hostnameOf(), username: this.usernameOf(), startedAt: this.run.startedAt };
    }
    if (this.starting) {
      const joined = await this.starting;
      if (this.currentRun() !== joined) throw new ServerTerminalError("transitioning");
      joined.join(deviceId);
      console.info(`[aether] 서버 터미널 합류 device=${deviceId ? deviceId.slice(0, 8) : "local"}`);
      return { already: true, hostname: this.hostnameOf(), username: this.usernameOf(), startedAt: joined.startedAt };
    }

    const shell = this.shellOf();
    const cwd = this.cwdOf();
    const env = this.envOf();
    const pending = (async () => {
      let created: TerminalRun;
      try {
        created = await TerminalRun.create({
          id: SERVER_TERMINAL_ID,
          host: this.hostOf(),
          spawn: { file: shell.file, args: shell.args, cwd, env, cols: req.cols, rows: req.rows },
          owner: req.clientId,
        });
        await created.started();
      } catch (e) {
        const code = (e as { code?: string }).code;
        throw new ServerTerminalError(code === "unavailable" ? "unavailable" : "launch_failed", e instanceof Error ? e.message : String(e));
      }
      if (this.shuttingDown) {
        await created.stop("shutdown").catch(() => {});
        throw new ServerTerminalError("transitioning");
      }
      this.run = created;
      created.onViewersChange((count) => {
        if (this.run !== created) return;
        if (count > 0) this.clearIdle();
        else this.armIdle(created);
      });
      created.onExit(() => {
        if (this.run === created) {
          this.clearIdle();
          this.run = undefined;
          console.info("[aether] 서버 터미널 종료");
          this.onAfterExit();
        }
      });
      this.armIdle(created);
      return created;
    })();

    this.starting = pending;
    try {
      const started = await pending;
      started.join(deviceId);
      console.info(`[aether] 서버 터미널 시작 device=${deviceId ? deviceId.slice(0, 8) : "local"}`);
      return { already: false, hostname: this.hostnameOf(), username: this.usernameOf(), startedAt: started.startedAt };
    } finally {
      if (this.starting === pending) this.starting = undefined;
    }
  }

  async stop(mode: "user" | "shutdown" = "user"): Promise<void> {
    this.clearIdle();
    const pending = this.starting;
    if (pending) {
      await pending.catch(() => {});
    }
    const cur = this.run;
    if (!cur) return;
    await cur.stop(mode);
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    await this.stop("shutdown").catch(() => {});
  }
}

export const serverTerminal = new ServerTerminalManager({
  host: () => getPtyHost(),
  onAfterExit: () => invalidateAllProviderAuth(),
});
