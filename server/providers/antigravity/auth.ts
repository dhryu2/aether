import { FailureTracker } from "../failureTracking";
import { reportError } from "../../observability/report";
/**
 * Antigravity 인증 — Google 로그인 중계(PTY)와 로그인 상태 조회.
 *
 * 로그인: `agy acp --login`을 PTY로 띄운다. SSH 접속 환경변수가 있으면 브라우저를 띄우지 않고 주소만
 * 찍으므로, 그 주소를 사용자에게 주고 화면에서 받은 인증 코드를 PTY에 써 넣는다(코드 제출 방식).
 * 상태: 별도 상태 명령이 없어 `agy models`가 성공하고 모델이 1개 이상이면 로그인된 것으로 본다.
 *
 * ⚠️ 로그인 주소와 코드는 로그인 자격이다. 로그로 남기지 않는다. 토큰 저장소는 읽지도 복사하지도 않는다.
 */
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import type * as NodePty from "node-pty";
import type { IPty } from "node-pty";
import { st } from "../../i18n";
import type { AuthStatus, LoginProgress, LoginStart, ProviderAuth } from "../types";
import { antigravityChildEnv, resolveAntigravityBin, runAntigravityCli } from "./env";
import { parseAntigravityModelsOutput } from "./models";
import { resolveLaunch } from "../installed";

const failures = new FailureTracker();

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const URL_WAIT_MS = 20_000;
const CODE_WAIT_MS = 30_000;
const STATUS_TIMEOUT_MS = 10_000;
const STATUS_CACHE_MS = 60_000;
const BUFFER_CAP = 32 * 1024;
/** PTY 줄바꿈이 주소를 자르지 않게 넓게 잡는다. 400 이상은 줄바꿈이 깨질 수 있어 시험 때 실측했다. */
const PTY_COLS = 2000;

type Phase = "starting" | "awaiting_code" | "exchanging";
type Login = {
  id: string;
  phase: Phase;
  url?: string;
  term: IPty;
  buffer: string;
  exited: boolean;
  exitCode?: number;
  /** 인증 코드를 보냈는가. 이 뒤의 정상 종료는 로그인 성공 후보다. */
  submitted: boolean;
  /** 코드를 보낸 뒤 정상 종료했을 때의 마무리. submitCode가 기다리다 30초를 넘겨도 이어서 끝난다. */
  done?: Promise<{ status: "success" | "error"; message: string }>;
  timer: ReturnType<typeof setTimeout>;
};

let active: Login | null = null;
let statusCache: { at: number; data: AuthStatus } | null = null;
let lastOutcome: { id: string; status: "success" | "error"; message: string } | null = null;
let helperFixed = false;
let codeWaitMs = CODE_WAIT_MS;

/** node-pty는 로그인을 시작할 때만 불러온다. 모듈이 없어도 서버는 뜬다. */
let ptyLoading: Promise<{ default: typeof NodePty }> | undefined;
async function loadPty() {
  ptyLoading ??= import("node-pty");
  try {
    const mod = await ptyLoading;
    return mod.default ?? mod;
  } catch (cause) {
    ptyLoading = undefined;
    failures.report(cause, { component: "auth", operation: "auth.pty.load", severity: "warning" });
    throw new Error(st("routes.claudeAuth.ptyUnavailable"), { cause });
  }
}

/** node-pty의 prebuilt spawn-helper가 설치 때 실행 비트를 잃는 경우를 첫 사용 전에 한 번 고친다. */
function ensureSpawnHelperExecutable(): void {
  if (helperFixed) return;
  helperFixed = true;
  try {
    const pkgDir = path.dirname(createRequire(import.meta.url).resolve("node-pty/package.json"));
    const candidates = [path.join(pkgDir, "build", "Release", "spawn-helper")];
    const prebuilds = path.join(pkgDir, "prebuilds");
    if (fs.existsSync(prebuilds)) for (const d of fs.readdirSync(prebuilds)) candidates.push(path.join(prebuilds, d, "spawn-helper"));
    for (const h of candidates) {
      try {
        if (fs.existsSync(h) && !(fs.statSync(h).mode & 0o111)) fs.chmodSync(h, 0o755);
      } catch (error) {
        failures.file(error, { component: "auth", operation: "auth.spawn_helper.chmod" }, h);
      }
    }
  } catch (e) {
    void reportError(e, { component: "provider", operation: "provider.auth.helper" });
  }
}

/** 로그인용 환경. 원격 접속처럼 보이게 해야 agy가 브라우저를 띄우지 않고 주소를 찍는다. */
function loginEnv(): Record<string, string> {
  return {
    ...(antigravityChildEnv({ SSH_CONNECTION: "127.0.0.1 50000 127.0.0.1 22", SSH_TTY: "/dev/pts/0" }) as Record<string, string>),
  };
}

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
}

/**
 * PTY 출력에서 로그인 주소를 꺼낸다. 뒤에 공백이나 줄바꿈이 온 온전한 주소만 받는다(출력이 두 조각으로 오면
 * 앞조각만 주소로 내보내 잘린 주소를 사용자에게 주게 된다). 로그인 주소는 Google 인증 주소만 믿는다.
 */
export function parseLoginUrl(buffer: string): string | null {
  const m = stripAnsi(buffer).match(/(https:\/\/accounts\.google\.com\/o\/oauth2\/\S+)\s/);
  return m ? m[1] : null;
}

/** 코드를 보낸 로그인이 정상 종료했다. 실제로 로그인됐는지 확인하고 결말을 적는다. 그동안 poll은 pending이다. */
async function completeLogin(s: Login): Promise<{ status: "success" | "error"; message: string }> {
  statusCache = null;
  let verified = true;
  try {
    verified = (await probeStatus()).loggedIn;
  } catch {
    // 확인 자체가 실패하면 로그인 프로세스의 정상 종료를 믿는다.
  }
  const message = verified ? st("routes.providerAuth.completed") : st("notice.antigravity.loginVerifyFailed");
  dispose(s);
  lastOutcome = { id: s.id, status: verified ? "success" : "error", message };
  return { status: verified ? "success" : "error", message };
}

function dispose(s: Login): void {
  clearTimeout(s.timer);
  try {
    s.term.kill();
  } catch {
    /* 이미 죽음 */
  }
  if (active === s) active = null;
  // 결말을 아직 안 적었으면 여기서 적는다(시간 초과·취소). 안 적으면 poll이 이 로그인을 모르는 것으로 답한다.
  if (lastOutcome?.id !== s.id) lastOutcome = { id: s.id, status: "error", message: st("routes.providerAuth.interrupted") };
}

function waitFor<T>(s: Login, probe: () => T | null, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const start = Date.now();
    const tick = () => {
      const v = probe();
      if (v != null) return resolve(v);
      if (s.exited || Date.now() - start >= ms) return resolve(null);
      setTimeout(tick, 100);
    };
    tick();
  });
}

const AUTH_FAILURE_RE = /authentication required|not authenticated|unauthenticated|not logged in|login required|please (?:log ?in|sign ?in)|sign[- ]in required/i;

/** 인증 문구 없이 실패하면(네트워크 등) throw한다. 로그아웃으로 단정하지 않는다. */
async function probeStatus(): Promise<AuthStatus> {
  const r = await runAntigravityCli(["models"], STATUS_TIMEOUT_MS, `agy models가 ${STATUS_TIMEOUT_MS}ms를 넘겼다`);
  if (r.code === 0) {
    // 아무 출력 없이 성공한 것은 로그아웃의 증거가 아니다(비정상 실행). 캐시하지 않도록 던진다.
    if (!r.stdout.trim()) throw new Error("agy models가 출력 없이 끝났다");
    return { loggedIn: parseAntigravityModelsOutput(r.stdout).length > 0 };
  }
  if (AUTH_FAILURE_RE.test(r.stdout + "\n" + r.stderr)) return { loggedIn: false };
  throw new Error(`agy models가 실패했다(종료 코드 ${r.code ?? "-"}): ${r.stderr.trim().slice(-300)}`);
}

export const antigravityAuth: ProviderAuth = {
  async status(): Promise<AuthStatus> {
    if (statusCache && Date.now() - statusCache.at < STATUS_CACHE_MS) return statusCache.data;
    const data = await probeStatus();
    statusCache = { at: Date.now(), data };
    return data;
  },

  async start(): Promise<LoginStart> {
    if (active) dispose(active);
    const pty = await loadPty();
    ensureSpawnHelperExecutable();
    const launch = resolveLaunch(resolveAntigravityBin());
    const term = pty.spawn(launch.command, [...launch.args, "acp", "--login"], {
      name: "xterm-256color",
      cols: PTY_COLS,
      rows: 40,
      env: loginEnv(),
    });
    const s: Login = {
      id: randomUUID(),
      phase: "starting",
      term,
      buffer: "",
      exited: false,
      submitted: false,
      timer: setTimeout(() => dispose(s), LOGIN_TIMEOUT_MS),
    };
    s.timer.unref?.();
    active = s;
    term.onData((d) => {
      s.buffer += d;
      if (s.buffer.length > BUFFER_CAP) s.buffer = s.buffer.slice(-BUFFER_CAP);
      s.url ??= parseLoginUrl(s.buffer) ?? undefined;
    });
    term.onExit((e) => {
      s.exited = true;
      s.exitCode = e.exitCode;
      if (s.submitted && e.exitCode === 0) s.done = completeLogin(s);
    });
    const url = await waitFor(s, () => s.url ?? null, URL_WAIT_MS);
    if (!url) {
      dispose(s);
      throw new Error(st("notice.antigravity.loginOutputMissing"));
    }
    s.phase = "awaiting_code";
    lastOutcome = null;
    return { mode: "submitCode", loginId: s.id, url };
  },

  async submitCode(loginId, code) {
    const s = active;
    if (!s || s.id !== loginId) throw new Error(st("routes.providerAuth.unknownLogin"));
    if (s.phase !== "awaiting_code") throw new Error(st("routes.providerAuth.unknownLogin"));
    // 코드는 한 줄이어야 한다. 줄바꿈이나 제어문자가 섞이면 PTY에 다른 입력이 들어갈 수 있어 보내지 않는다.
    const line = code.trim();
    if (!line || /[\x00-\x1f\x7f]/.test(line)) return { status: "invalid_code", message: st("notice.antigravity.loginCodeRejected") };
    s.phase = "exchanging";
    s.submitted = true;
    s.buffer = "";
    s.term.write(line + "\r");
    await waitFor(s, () => (s.exited ? true : null), codeWaitMs);
    if (s.done) return s.done;
    if (!s.exited) {
      // 프로세스가 살아 있다. 코드를 다시 물었거나 아직 교환 중이다. 틀렸다고 단정하지 않고 같은 로그인에서 다시 시도하게 한다.
      // 늦게 정상 종료하면 poll이 성공으로 끝난다.
      s.phase = "awaiting_code";
      return { status: "invalid_code", message: st("notice.antigravity.loginCodePending") };
    }
    dispose(s);
    const message = st("routes.providerAuth.loginFailed");
    lastOutcome = { id: s.id, status: "error", message };
    return { status: "error", message };
  },

  async poll(loginId: string): Promise<LoginProgress> {
    if (active?.id === loginId) return { status: "pending" };
    if (lastOutcome?.id === loginId) return { status: lastOutcome.status, message: lastOutcome.message };
    return { status: "error", message: st("routes.providerAuth.unknownLogin") };
  },

  cancel(loginId?: string): void {
    if (active && (!loginId || active.id === loginId)) {
      const s = active;
      dispose(s);
      lastOutcome = { id: s.id, status: "error", message: st("routes.providerAuth.cancelled") };
    }
  },

  disposeAll(): void {
    if (active) dispose(active);
  },
};

export function __setAntigravityCodeWaitForTest(ms: number): void {
  codeWaitMs = ms;
}

export function __resetAntigravityAuthForTest(): void {
  if (active) dispose(active);
  statusCache = null;
  lastOutcome = null;
}
