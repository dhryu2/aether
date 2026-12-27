/**
 * 서버 터미널(단일 OS 셸)과 인증 캐시 무효화 검증 — 가짜 PtyHost만 쓴다(실제 셸/모델 호출 0).
 * 운영 데이터는 건드리지 않는다: 임시 데이터 폴더.
 */
import assert from "node:assert";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-server-terminal-")));
process.env.AETHER_DATA_DIR = DATA;
process.env.AETHER_JWT_SECRET = "test-secret-must-not-leak-to-shell-environment";
process.env.AETHER_ADMIN_TOKEN = "test-admin-token-must-not-leak";

const { config } = await import("../config");
const { grantReauth, clearReauth } = await import("../auth/reauth");
const { ServerTerminalManager, resolveOsShell } = await import("../sessions/terminal/serverTerminal");
const { createServerTerminalRouter } = await import("../routes/serverTerminal");
const { providersRouter } = await import("../routes/providers");
const { __registerProviderForTest } = await import("../providers/registry");
const mock = await import("./support/mockProvider");
type PtyHost = import("../sessions/terminal/ptyHost").PtyHost;
type PtyHostEvent = import("../sessions/terminal/ptyHost").PtyHostEvent;
type PtyHostRequest = import("../sessions/terminal/ptyHost").PtyHostRequest;

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  cond ? pass++ : fail++;
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitUntil(cond: () => boolean, ms = 2000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (cond()) return true;
    await sleep(10);
  }
  return cond();
}

function makeFakeHost(opts: { spawnDelayMs?: number } = {}) {
  const listeners = new Set<(e: PtyHostEvent) => void>();
  const spawns: Extract<PtyHostRequest, { op: "spawn" }>[] = [];
  const writes: { id: string; data: string }[] = [];
  const kills: { id: string; mode: string }[] = [];
  const emit = (e: PtyHostEvent) => { for (const fn of [...listeners]) fn(e); };
  const host: PtyHost = {
    send(req) {
      if (req.op === "spawn") {
        spawns.push(req);
        const fire = () => emit({ ev: "spawned", id: req.id, pid: 12345, token: "tok", startedAt: Date.now() });
        if (opts.spawnDelayMs) setTimeout(fire, opts.spawnDelayMs);
        else queueMicrotask(fire);
      } else if (req.op === "write") {
        writes.push({ id: req.id, data: req.data });
      } else if (req.op === "kill") {
        kills.push({ id: req.id, mode: req.mode });
        queueMicrotask(() => emit({ ev: "exit", id: req.id, code: 0, signal: null }));
      }
    },
    onEvent(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  return { host, spawns, writes, kills, emit };
}

console.log("\n=== OS 셸 해석 ===");
{
  const mac = resolveOsShell("darwin", { SHELL: "/bin/sh" });
  check(mac.file === "/bin/sh" && mac.args.length === 0, "POSIX sh는 -l 없이 띄운다", mac);
  const win = resolveOsShell("win32", { COMSPEC: "C:\\Windows\\System32\\cmd.exe", PATH: "" });
  check(win.file.toLowerCase().includes("cmd.exe"), "Windows에서 pwsh/powershell이 없으면 COMSPEC을 쓴다", win);
}

console.log("\n=== 동시 시작 단일화·비밀 환경변수 제거·미연결 유휴 종료 ===");
{
  const fake = makeFakeHost({ spawnDelayMs: 40 });
  let afterExitCalls = 0;
  const mgr = new ServerTerminalManager({
    host: () => fake.host,
    shell: () => ({ file: "/bin/sh", args: [] }),
    idleMs: 120,
    onAfterExit: () => { afterExitCalls++; },
    hostname: () => "test-host",
    username: () => "test-user",
  });

  // 동시에 3건 시작해도 셸은 하나만 뜬다.
  const [r1, r2, r3] = await Promise.all([
    mgr.start({ clientId: "client-01", cols: 80, rows: 24 }, "dev-a"),
    mgr.start({ clientId: "client-02", cols: 80, rows: 24 }, "dev-b"),
    mgr.start({ clientId: "client-03", cols: 80, rows: 24 }, "dev-c"),
  ]);
  check(fake.spawns.length === 1, "동시 시작 요청 3건이 PTY 1개로 합쳐진다", fake.spawns.length);
  check([r1.already, r2.already, r3.already].filter((x) => !x).length === 1, "첫 요청 1건만 already=false다", [r1.already, r2.already, r3.already]);
  check(fake.spawns[0].cwd === os.homedir(), "시작 폴더는 홈 폴더로 고정된다", fake.spawns[0].cwd);
  check(!("AETHER_JWT_SECRET" in fake.spawns[0].env) && !("AETHER_ADMIN_TOKEN" in fake.spawns[0].env), "셸 환경에 Aether 비밀 변수가 없다");

  // 스트림이 붙어 있는 동안은 유휴 시간이 지나도 유지된다.
  const run = mgr.currentRun()!;
  const detach = run.attach({ clientId: "client-01", send: () => {}, close: () => {} });
  await sleep(180);
  check(mgr.isRunning, "연결된 화면이 있으면 유휴 시간이 지나도 유지된다");

  // 끊겼다가 120ms 전에 다시 붙으면 타이머가 취소된다.
  detach();
  await sleep(50);
  const detach2 = run.attach({ clientId: "client-01", send: () => {}, close: () => {} });
  await sleep(150);
  check(mgr.isRunning, "유휴 종료 전 재연결되면 셸이 유지된다");

  // 마지막 화면이 끊기면 유휴 시간 뒤 종료되고 onAfterExit가 불린다.
  detach2();
  check(await waitUntil(() => !mgr.isRunning, 1000), "연결이 모두 끊기면 유휴 시간 뒤 자동 종료된다");
  check(afterExitCalls === 1, "종료 시 캐시 무효화 콜백이 1회 불린다", afterExitCalls);
}

console.log("\n=== HTTP 보안 경계(재확인·참여자·원격 스위치·요청 본문 무시) ===");
{
  const fake = makeFakeHost();
  const mgr = new ServerTerminalManager({
    host: () => fake.host,
    shell: () => ({ file: "/bin/sh", args: [] }),
    idleMs: 60_000,
    hostname: () => "srv-alpha",
    username: () => "alice",
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const dev = req.header("x-test-device") ?? "dev-a";
    req.auth = { login: "owner", via: "password", tokenId: dev } as typeof req.auth;
    if (req.header("x-test-remote") === "1") {
      Object.defineProperty(req, "socket", { value: { remoteAddress: "203.0.113.10" }, configurable: true });
    }
    next();
  });
  app.use("/api/server-terminal", createServerTerminalRouter(mgr));
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;

  const call = (method: string, url: string, opts: { headers?: Record<string, string>; body?: unknown } = {}) =>
    new Promise<{ status: number; json: any }>((resolve, reject) => {
      const data = opts.body !== undefined ? JSON.stringify(opts.body) : "";
      const headers: Record<string, string | number> = { ...opts.headers };
      if (data) {
        headers["content-type"] = "application/json";
        headers["content-length"] = Buffer.byteLength(data);
      }
      const req = http.request({ host: "127.0.0.1", port, method, path: url, headers }, (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => {
          let json: any = null;
          try { json = JSON.parse(text); } catch { /* 빈 응답 */ }
          resolve({ status: res.statusCode ?? 0, json });
        });
      });
      req.on("error", reject);
      if (data) req.write(data);
      req.end();
    });

  const cfg = config as { authMode: string; remoteTerminal: boolean };
  const saved = { authMode: cfg.authMode, remoteTerminal: cfg.remoteTerminal };
  try {
    cfg.authMode = "password";
    cfg.remoteTerminal = true;
    clearReauth();

    const st0 = await call("GET", "/api/server-terminal/status");
    check(st0.status === 200 && st0.json.running === false && st0.json.hostname === "srv-alpha" && st0.json.username === "alice" && st0.json.allowed === true, "상태 조회 응답 모양", st0.json);

    // 1) 재확인 없이 시작 거부
    const denied = await call("POST", "/api/server-terminal", { body: { clientId: "client-aa", cols: 80, rows: 24 } });
    check(denied.status === 403 && denied.json?.code === "reauth_required", "재확인 없으면 403 reauth_required", denied);

    // 2) 재확인 후 시작 성공(임의 cwd/shell 필드는 무시)
    grantReauth("dev-a");
    const started = await call("POST", "/api/server-terminal", {
      headers: { "x-test-device": "dev-a" },
      body: { clientId: "client-aa", cols: 80, rows: 24, cwd: "/etc", shell: "/bin/evil", args: ["-c", "id"] },
    });
    check(started.status === 200 && started.json?.ok === true, "재확인 통과 기기는 시작 성공", started);
    check(fake.spawns[0].file === "/bin/sh" && fake.spawns[0].cwd === os.homedir(), "요청에 섞인 cwd·shell은 무시된다", fake.spawns[0]);

    // 3) 미참여 기기(dev-b)는 입력·크기·ack·스트림·종료 모두 거부
    const inpB = await call("POST", "/api/server-terminal/input", { headers: { "x-test-device": "dev-b" }, body: { clientId: "client-bb", seq: 1, data: "ls\n", claim: true } });
    const resB = await call("POST", "/api/server-terminal/resize", { headers: { "x-test-device": "dev-b" }, body: { clientId: "client-bb", cols: 100, rows: 30 } });
    const ackB = await call("POST", "/api/server-terminal/ack", { headers: { "x-test-device": "dev-b" }, body: { clientId: "client-bb", chars: 10 } });
    const strB = await call("GET", "/api/server-terminal/stream?clientId=client-bb", { headers: { "x-test-device": "dev-b" } });
    const delB = await call("DELETE", "/api/server-terminal", { headers: { "x-test-device": "dev-b" } });
    check(
      [inpB, resB, ackB, strB, delB].every((r) => r.status === 403 && r.json?.code === "not_participant"),
      "재확인·참여하지 않은 기기는 입력·크기·ack·스트림·종료가 모두 403 not_participant",
      [inpB.status, resB.status, ackB.status, strB.status, delB.status],
    );

    // 4) 참여 기기(dev-a)는 입력·종료 성공
    const inpA = await call("POST", "/api/server-terminal/input", { headers: { "x-test-device": "dev-a" }, body: { clientId: "client-aa", seq: 1, data: "echo ok\n", claim: true } });
    check(inpA.status === 204 && fake.writes[0]?.data === "echo ok\n", "참여 기기는 입력 성공", inpA);

    // 5) remoteTerminal=false + 원격 IP 차단
    cfg.remoteTerminal = false;
    const stRemote = await call("GET", "/api/server-terminal/status", { headers: { "x-test-remote": "1" } });
    const startRemote = await call("POST", "/api/server-terminal", { headers: { "x-test-device": "dev-a", "x-test-remote": "1" }, body: { clientId: "client-aa", cols: 80, rows: 24 } });
    check(stRemote.json?.allowed === false && startRemote.status === 403 && startRemote.json?.code === "remote_disabled", "remoteTerminal=false이면 원격 접속이 거부된다", { stRemote: stRemote.json, startRemote });
    cfg.remoteTerminal = true;

    const delA = await call("DELETE", "/api/server-terminal", { headers: { "x-test-device": "dev-a" } });
    check(delA.status === 200 && !mgr.isRunning, "참여 기기가 셸을 종료한다", delA);
  } finally {
    cfg.authMode = saved.authMode;
    cfg.remoteTerminal = saved.remoteTerminal;
    clearReauth();
    await mgr.shutdown();
    server.close();
  }
}

console.log("\n=== 로그인 상태 캐시 무효화 경쟁(세대 번호) 및 loginCommand 노출 ===");
{
  let slowResolve: ((v: { loggedIn: boolean }) => void) | undefined;
  let calls = 0;
  let cache: { at: number; data: { loggedIn: boolean } } | null = null;
  let gen = 0;
  const racingAuth = {
    async status() {
      if (cache && Date.now() - cache.at < 60_000) return cache.data;
      const g = gen;
      const idx = ++calls;
      const data = idx === 1
        ? await new Promise<{ loggedIn: boolean }>((r) => { slowResolve = r; })
        : { loggedIn: true };
      if (g === gen) cache = { at: Date.now(), data };
      return data;
    },
    invalidate() {
      gen++;
      cache = null;
    },
  };
  const customId = "mock-auth-race";
  const unregister = __registerProviderForTest({
    ...mock.mockEntry,
    id: customId as any,
    services: {
      ...mock.mockServices,
      provider: customId as any,
      displayName: "RaceMock",
      auth: racingAuth,
      loginCommand: "race-cli auth login",
      availability: async () => ((await racingAuth.status()).loggedIn ? { available: true } : { available: false, reason: "logged_out" }),
    },
  });

  const app = express();
  app.use("/api/providers", providersRouter);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  try {
    const listRes = (await (await fetch(`${base}/api/providers`)).json()) as { providers: { id: string; loginCommand?: string }[] };
    const found = listRes.providers.find((p) => p.id === customId);
    check(found?.loginCommand === "race-cli auth login", "GET /api/providers가 어댑터의 loginCommand를 노출한다", found);

    // 1) 옛 조회(로그인 전) 시작
    const oldReq = fetch(`${base}/api/providers/availability`).then((r) => r.json());
    await waitUntil(() => !!slowResolve);

    // 2) 그 사이 로그인 완료 후 fresh=1 조회 (invalidate 발생)
    const freshRes = (await (await fetch(`${base}/api/providers/availability?fresh=1`)).json()) as { availability: Record<string, { available: boolean }> };
    check(freshRes.availability[customId]?.available === true, "fresh=1 조회는 최신 로그인 상태를 돌려준다", freshRes.availability[customId]);

    // 3) 옛 조회가 뒤늦게 loggedIn=false로 끝나도 새 캐시를 덮어쓰지 못한다
    slowResolve!({ loggedIn: false });
    await oldReq;
    const afterRes = (await (await fetch(`${base}/api/providers/availability`)).json()) as { availability: Record<string, { available: boolean }> };
    check(afterRes.availability[customId]?.available === true, "옛 조회가 늦게 끝나도 무효화 뒤 새 캐시를 덮어쓰지 않는다", afterRes.availability[customId]);
  } finally {
    unregister();
    server.close();
  }
}

console.log(`\n${fail === 0 ? "✅" : "❌"} server_terminal: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
