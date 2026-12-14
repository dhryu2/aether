/**
 * 실모델 터미널 왕복 — 임시 데이터 폴더의 격리 서버에서 provider별로
 * 세션 → GUI 한 턴 → 터미널 진입 → 화면 수신 → 복귀 → GUI 한 턴을 확인한다.
 *
 * 실행: npx tsx test/terminal_live.ts [--provider codex] [--model m] [--effort e] [--list-models]
 *       npx tsx test/terminal_live.ts --provider codex --interactive   (사람이 직접 입력, 자동 모드 아님)
 * 자동 모드는 터미널에 키를 보내지 않는다(크기 변경만). 신뢰 질문 같은 대화상자가 떠 있어도 기록만 하고 복귀한다.
 * 비결정·비CI 시험이다. 각 provider의 로그인과 네트워크가 필요하고 모델 호출을 쓴다.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "aether-termlive-"));
const PORT = 8799;
const BASE = { host: "127.0.0.1", port: PORT };
const CLIENT = "live-client-1";
const COLS = 100;
const ROWS = 30;
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const argv = process.argv.slice(2);
const opt = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const flag = (name: string) => argv.includes(`--${name}`);
const ALL = ["claude", "codex", "grok", "antigravity", "ollama"];
const DEFAULT_MODEL: Record<string, string> = { claude: "haiku" };

type Res = { status: number; body: string };
function request(method: string, urlPath: string, body?: unknown): Promise<Res> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ ...BASE, path: urlPath, method, headers: payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : undefined }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}
const json = <T>(r: Res) => JSON.parse(r.body) as T;

/** SSE를 열어 data 줄마다 콜백을 부른다. 반환값은 닫는 함수. */
function openSse(urlPath: string, onData: (m: any) => void): () => void {
  const req = http.request({ ...BASE, path: urlPath, method: "GET" }, (res) => {
    let buf = "";
    res.setEncoding("utf8");
    res.on("data", (c) => {
      buf += c;
      for (let end = buf.indexOf("\n\n"); end >= 0; end = buf.indexOf("\n\n")) {
        const line = buf.slice(0, end).split("\n").find((p) => p.startsWith("data: "));
        buf = buf.slice(end + 2);
        if (!line) continue;
        try {
          onData(JSON.parse(line.slice(6)));
        } catch {
          // 데이터 평면 밖 메시지는 무시.
        }
      }
    });
  });
  req.on("error", () => {});
  req.end();
  return () => req.destroy();
}

async function waitHealthy() {
  for (const t0 = Date.now(); Date.now() - t0 < 30_000; await delay(200)) {
    try {
      if ((await request("GET", "/api/health")).status === 200) return;
    } catch {
      // 부팅 중.
    }
  }
  throw new Error("격리 서버 health timeout");
}

const killGroup = (c: ChildProcess) => {
  try {
    if (c.pid) process.kill(-c.pid, "SIGTERM");
  } catch {
    // 이미 종료.
  }
};

type Row = { provider: string; model?: string; skipped?: string; entered?: boolean; screen?: string; flags: string[]; imported?: number; importFailed?: boolean; ended?: boolean; turn1?: boolean; turn2?: boolean; ms: number; error?: string };

/** 화면 글자에서 보고용 단서만 뽑는다. 판단이 아니라 기록이다. */
function flagsOf(screen: string): string[] {
  const f: string[] = [];
  if (/trust|신뢰|do you want to|allow .* (folder|directory)/i.test(screen)) f.push("신뢰 질문 의심");
  if (/update (available|now)|new version|업데이트|upgrade/i.test(screen)) f.push("업데이트 안내 의심");
  if (/error|failed|unknown|invalid|not found|panic|exception/i.test(screen)) f.push("오류 글자 의심");
  return f.length ? f : screen.trim() ? ["정상 화면으로 보임"] : ["빈 화면"];
}

async function waitTurns(events: any[], n: number, ms = 120_000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await delay(200)) {
    if (events.filter((e) => e.events?.some((a: any) => a.type === "turn_completed")).length >= n) return true;
  }
  return false;
}

/** 사람이 직접 칠 때만 쓴다. 자동 모드는 이 함수를 부르지 않는다. */
async function interactive(id: string) {
  let seq = 0;
  const send = (data: string) => void request("POST", `/api/sessions/${id}/terminal/input`, { clientId: CLIENT, seq: ++seq, data, claim: seq === 1 });
  console.log("터미널에 입력할 수 있다. Ctrl-]를 누르면 복귀한다.\n");
  const out = openSse(`/api/sessions/${id}/terminal/stream?clientId=${CLIENT}`, (m) => {
    if (m.t === "snapshot" || m.t === "out") process.stdout.write(m.data);
  });
  process.stdin.setRawMode?.(true);
  await new Promise<void>((resolve) => {
    process.stdin.on("data", (d) => {
      const s = String(d);
      if (s.includes("\x1d")) return resolve();
      send(s);
    });
  });
  process.stdin.setRawMode?.(false);
  out();
}

async function runProvider(name: string, avail: Record<string, any>): Promise<Row> {
  const t0 = Date.now();
  const row: Row = { provider: name, flags: [], ms: 0 };
  const a = avail[name];
  if (!a) return { ...row, skipped: "등록되지 않음" };
  if (!a.available) return { ...row, skipped: `쓸 수 없음(${a.reason})` };
  const model = opt("model") ?? DEFAULT_MODEL[name];
  row.model = model;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), `aether-termlive-cwd-${name}-`));
  const events: any[] = [];
  let closeEvents = () => {};
  let closeTerm = () => {};
  try {
    const created = await request("POST", "/api/sessions", { provider: name, cwd, ...(model ? { model } : {}) });
    if (created.status !== 201) return { ...row, error: `세션 생성 ${created.status} ${created.body.slice(0, 200)}`, ms: Date.now() - t0 };
    const id = json<{ id: string }>(created).id;
    if (flag("list-models")) {
      const list = await request("GET", `/api/sessions/${id}/models`);
      const ms = json<{ models: { value: string; displayName: string; supportedEffortLevels?: string[] }[] }>(list).models ?? [];
      console.log(`[${name}] 모델: ${ms.map((m) => `${m.value}${m.supportedEffortLevels ? `(${m.supportedEffortLevels.join("/")})` : ""}`).join(", ")}`);
      return { ...row, skipped: "모델 목록만 출력", ms: Date.now() - t0 };
    }
    const effort = opt("effort");
    if (effort) await request("POST", `/api/sessions/${id}/effort`, { effort });
    closeEvents = openSse(`/api/sessions/${id}/stream?since=0`, (m) => typeof m.seq === "number" && events.push(m));
    await delay(300);

    await request("POST", `/api/sessions/${id}/message`, { text: "Reply with only: PONG" });
    row.turn1 = await waitTurns(events, 1);
    if (!row.turn1) return { ...row, error: "첫 GUI 턴이 끝나지 않음", ms: Date.now() - t0 };

    if (flag("interactive")) {
      const r = await request("POST", `/api/sessions/${id}/terminal`, { clientId: CLIENT, cols: process.stdout.columns ?? COLS, rows: process.stdout.rows ?? ROWS });
      if (r.status !== 200) return { ...row, error: `진입 ${r.status} ${r.body.slice(0, 200)}`, ms: Date.now() - t0 };
      await interactive(id);
      const back = await request("DELETE", `/api/sessions/${id}/terminal`);
      console.log(`복귀: ${back.body}`);
      return { ...row, entered: true, ms: Date.now() - t0 };
    }

    const enter = await request("POST", `/api/sessions/${id}/terminal`, { clientId: CLIENT, cols: COLS, rows: ROWS });
    if (enter.status !== 200) return { ...row, entered: false, error: `진입 ${enter.status} ${enter.body.slice(0, 200)}`, ms: Date.now() - t0 };
    row.entered = true;

    // 화면 거울: 받은 snapshot·out을 headless 터미널에 쓰고 글자만 읽는다.
    const xh = (await import("@xterm/headless")) as any;
    const Terminal = xh.Terminal ?? xh.default?.Terminal;
    const term = new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true });
    let gotSnapshot = false;
    let lastOut = Date.now();
    closeTerm = openSse(`/api/sessions/${id}/terminal/stream?clientId=${CLIENT}`, (m) => {
      if (m.t === "snapshot") gotSnapshot = true;
      if (m.t === "snapshot" || m.t === "out") {
        term.write(m.data);
        lastOut = Date.now();
      }
    });
    // 크기 변경만 허용된 예외 — 입력은 보내지 않는다.
    await delay(1000);
    await request("POST", `/api/sessions/${id}/terminal/resize`, { clientId: CLIENT, cols: COLS + 10, rows: ROWS });
    term.resize(COLS + 10, ROWS);
    // 화면이 4초 동안 조용해질 때까지(최대 40초) 기다린다.
    for (const w0 = Date.now(); Date.now() - w0 < 40_000 && !(gotSnapshot && Date.now() - lastOut > 4000); await delay(250));
    const buf = term.buffer.active;
    const lines: string[] = [];
    for (let y = 0; y < buf.length; y++) lines.push(buf.getLine(y)?.translateToString(true) ?? "");
    row.screen = lines.filter((l) => l.trim()).join("\n");
    row.flags = gotSnapshot ? flagsOf(row.screen) : ["스냅샷 못 받음"];
    term.dispose();
    closeTerm();

    const back = await request("DELETE", `/api/sessions/${id}/terminal`);
    if (back.status !== 200) return { ...row, error: `복귀 ${back.status} ${back.body.slice(0, 200)}`, ms: Date.now() - t0 };
    const b = json<{ imported: number; importFailed?: boolean }>(back);
    row.imported = b.imported;
    row.importFailed = b.importFailed === true;
    for (const w0 = Date.now(); Date.now() - w0 < 5000 && !events.some((e) => e.kind === "notice" && e.notice === "terminal_ended"); await delay(200));
    row.ended = events.some((e) => e.kind === "notice" && e.notice === "terminal_ended");

    await request("POST", `/api/sessions/${id}/message`, { text: "Reply with only: PONG2" });
    row.turn2 = await waitTurns(events, 2);
  } catch (e) {
    row.error = String(e);
  } finally {
    closeEvents();
    closeTerm();
    fs.rmSync(cwd, { recursive: true, force: true });
    row.ms = Date.now() - t0;
  }
  return row;
}

async function main() {
  const wanted = opt("provider") ? [opt("provider")!] : ALL;
  let logs = "";
  const childEnv: NodeJS.ProcessEnv = { ...process.env, PORT: String(PORT), AETHER_DATA_DIR: DATA_DIR, AETHER_AUTH_MODE: "off", AETHER_SEARCH: "0", AETHER_SERVE_STATIC: "0" };
  // 운영 앱에서 물려받은 설정·DB 경로를 지워 시험 서버가 운영 데이터를 열지 못하게 한다.
  delete childEnv.AETHER_CONFIG;
  delete childEnv.AETHER_DB_PATH;
  const child = spawn("node", ["--import", "tsx", "index.ts"], {
    cwd: SERVER_DIR,
    env: childEnv,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (c) => (logs += String(c)));
  child.stderr?.on("data", (c) => (logs += String(c)));
  console.log(`시험 서버 pid=${child.pid} 포트=${PORT} 데이터=${DATA_DIR}`);
  const rows: Row[] = [];
  try {
    await waitHealthy();
    const avail = json<{ availability: Record<string, any> }>(await request("GET", "/api/providers/availability")).availability;
    for (const name of wanted) {
      const r = await runProvider(name, avail);
      rows.push(r);
      console.log(`\n=== ${name} ===\n${JSON.stringify({ ...r, screen: undefined })}`);
      if (r.screen) console.log(`--- 화면 ---\n${r.screen}\n------------`);
    }
  } catch (e) {
    console.error(logs.split("\n").slice(-30).join("\n"));
    throw e;
  } finally {
    killGroup(child);
    await delay(500);
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
  }
  const bad = rows.filter(
    (r) => !r.skipped && (r.error || !r.entered || !r.ended || !r.turn2 || r.importFailed || r.flags.includes("스냅샷 못 받음") || r.flags.includes("빈 화면")),
  );
  console.log(`\n요약: 통과 ${rows.filter((r) => !r.skipped).length - bad.length}, 실패 ${bad.length}, 건너뜀 ${rows.filter((r) => r.skipped).length}`);
  if (bad.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
