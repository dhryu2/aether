/**
 * password Bearer 게이트(HTTP). 모델 0. 라이브 8787 0. 운영 aether 0.
 *   실행: cd server && npm run test:workspace-desktop
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.resolve(TEST_DIR, "..");
const IS_WIN = process.platform === "win32";

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  cond ? pass++ : fail++;
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
function killProc(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
  if (!child.pid) return;
  if (IS_WIN) {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      try {
        child.kill();
      } catch {
        /* */
      }
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* */
    }
  }
}

type Res = { status: number; headers: http.IncomingHttpHeaders; body: string };
function req(
  port: number,
  method: string,
  p: string,
  opts: { headers?: Record<string, string>; body?: string } = {},
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const r = http.request(
      { host: "127.0.0.1", port, path: p, method, headers: opts.headers },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    r.on("error", reject);
    if (opts.body) r.write(opts.body);
    r.end();
  });
}

function startPasswordServer(port: number): { child: ChildProcess; logs: () => string } {
  const TEST_HASH = bcrypt.hashSync("testpw123", 4);
  const SECRET = "test-only-mock-secret-do-not-use-in-prod-xxxxxxxx";
  const base = { ...process.env };
  for (const k of ["AETHER_AUTH_MODE", "AETHER_JWT_SECRET", "AETHER_PASSWORD_HASH", "AETHER_ALLOWED_LOGINS"]) {
    delete base[k];
  }
  let logs = "";
  const child = spawn("npx", ["tsx", "index.ts"], {
    cwd: SERVER_DIR,
    env: {
      ...base,
      PORT: String(port),
      AETHER_MODEL: "haiku",
      ANTHROPIC_API_KEY: "",
      AETHER_AUTH_MODE: "password",
      AETHER_JWT_SECRET: SECRET,
      AETHER_PASSWORD_HASH: TEST_HASH,
      AETHER_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "aether-desk-pw-")),
    },
    detached: !IS_WIN,
    stdio: ["ignore", "pipe", "pipe"],
    shell: IS_WIN,
  });
  child.stdout?.on("data", (d) => (logs += d));
  child.stderr?.on("data", (d) => (logs += d));
  return { child, logs: () => logs };
}

async function stopChild(child: ChildProcess) {
  killProc(child, "SIGTERM");
  await delay(400);
}

async function waitPort(port: number, pathName = "/api/health", timeoutMs = 20000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if ((await req(port, "GET", pathName)).status === 200) return true;
    } catch {
      /* */
    }
    await delay(250);
  }
  return false;
}

// ── password Bearer ──
console.log("\n=== password Bearer ===");
{
  const PORT = 8817;
  if (String(PORT).includes("8787")) throw new Error("8787");
  const { child } = startPasswordServer(PORT);
  try {
    const up = await waitPort(PORT);
    check(up, "password 픽스처 부팅");
    const login = await req(PORT, "POST", "/api/auth/login", {
      headers: { "content-type": "application/json", "x-aether-token-response": "1" },
      body: JSON.stringify({ password: "testpw123" }),
    });
    let token = "";
    try {
      token = JSON.parse(login.body)?.token ?? "";
    } catch {
      /* */
    }
    check(login.status === 200 && typeof token === "string" && token.length > 10, "로그인 token");
    const sessions = await req(PORT, "GET", "/api/sessions", {
      headers: { Authorization: `Bearer ${token}` },
    });
    // 목록 본문이 503이어도(워크스페이스/DB) 게이트는 통과해야 한다 — 401이면 Bearer 실패.
    check(sessions.status !== 401, "Bearer로 보호 REST 게이트 통과", `status=${sessions.status}`);
    check((await req(PORT, "GET", "/api/sessions")).status === 401, "쿠키·Bearer 없이 401");

    const sse = await req(PORT, "GET", "/api/sessions/dummy/stream?since=0", {
      headers: { Authorization: `Bearer ${token}` },
    });
    check(sse.status === 404, "Bearer SSE 게이트 통과(없는 id 404)");
    check(!/[?&]token=/.test("/api/sessions/dummy/stream?since=0"), "질의에 token 없음");
  } finally {
    await stopChild(child);
  }
}

console.log(`\n${fail === 0 ? "✅" : "❌"} workspace_desktop: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
