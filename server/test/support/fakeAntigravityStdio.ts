/**
 * 가짜 agy — 모델 호출 0.
 *
 * `agy acp`처럼 줄 단위 JSON-RPC를 말하되 대본대로만 답한다. `models`·`usage --json`·`acp --login`·
 * 배경 작업(`--input-format stream-json`)도 흉내 낸다. `AETHER_ANTIGRAVITY_BIN`에 이 스크립트를 가리키면
 * 서버는 진짜 agy를 띄운 줄 안다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StringDecoder } from "node:string_decoder";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const FAKE_AGY_SESSION_ID = "11111111-2222-4333-8444-555566667777";

export function makeFakeAntigravityBin(): { bin: string; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-fake-agy-"));
  const bin = path.join(dir, "agy");
  const tsx = path.resolve(HERE, "..", "..", "node_modules", ".bin", "tsx");
  const script = path.join(HERE, "fakeAntigravityStdio.ts");
  fs.writeFileSync(bin, `#!/bin/sh\nexec ${JSON.stringify(tsx)} ${JSON.stringify(script)} "$@"\n`, { mode: 0o755 });
  return { bin, dir };
}

const isMain = process.argv[1] ? fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)) : false;

type Json = Record<string, unknown>;

const MODELS = [
  { modelId: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
  { modelId: "gemini-4-hydrogen-xhigh", name: "Gemini 4 Hydrogen (XHigh)" },
  { modelId: "gemini-4-hydrogen-low", name: "Gemini 4 Hydrogen (Low)" },
];

function send(obj: Json) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function record(entry: Json) {
  const file = process.env.FAKE_AGY_CALLS_FILE;
  if (!file) return;
  try {
    fs.appendFileSync(file, JSON.stringify(entry) + "\n");
  } catch {
    /* 관측용 */
  }
}

/**
 * 멈춰 있되 부모(래퍼)가 죽으면 같이 끝난다. 시험은 래퍼 프로세스를 죽이므로, 그러면 이 자식이 고아로 남지 않게 한다.
 * 진짜 agy는 단일 실행 파일이라 이 걱정이 없다.
 */
function hang() {
  setInterval(() => {
    if (process.ppid === 1) process.exit(1);
  }, 50);
}

const asObj = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);

/** 글자 한가운데서 둘로 쪼개 쓴다. 청크 경계에서 글자가 깨지는지 보려는 것이다. */
async function writeSplit(text: string) {
  const buf = Buffer.from(text, "utf8");
  const cut = buf.indexOf(Buffer.from("한")) + 1; // 한(3바이트)의 두 번째 바이트
  process.stdout.write(buf.subarray(0, cut));
  await new Promise<void>((r) => setTimeout(r, 60));
  process.stdout.write(buf.subarray(cut));
}

/** `agy models` 흉내. FAKE_AGY_MODELS: ok(기본) | auth(인증 필요) | net(네트워크 실패) | empty(성공이지만 모델 없음) | silent(출력 없이 성공) | split(한글 이름이 청크 사이에서 쪼개짐) | hang */
async function runModels() {
  record({ method: "__models", params: { argv: process.argv.slice(2) } });
  const mode = process.env.FAKE_AGY_MODELS ?? "ok";
  if (mode === "hang") return hang();
  if (mode === "auth") {
    process.stderr.write("Error: authentication required. Run `agy acp --login`.\n");
    process.exit(1);
  }
  if (mode === "net") {
    process.stderr.write("Error: dial tcp: lookup example.invalid: no such host\n");
    process.exit(1);
  }
  if (mode === "silent") process.exit(0);
  if (mode === "split") {
    await writeSplit("Fetching available models...\nsplit-model\t한글 모델\n");
    process.exit(0);
  }
  process.stdout.write("Fetching available models...\n");
  if (mode !== "empty") for (const m of MODELS) process.stdout.write(`${m.modelId}\t${m.name}\n`);
  process.exit(0);
}

/** `agy usage --json` 흉내. */
function runUsage() {
  record({ method: "__usage", params: { pid: process.pid } });
  if (process.env.FAKE_AGY_USAGE === "hang") return hang();
  if (process.env.FAKE_AGY_USAGE === "fail") {
    process.stderr.write("usage failed\n");
    process.exit(1);
  }
  // full: 주간 창이 100%이고 먼 미래에 풀린다(한도 초과 뒤 풀리는 시각 조회 시험용)
  const full = process.env.FAKE_AGY_USAGE === "full";
  process.stdout.write(
    JSON.stringify({
      command: {
        data: {
          groups: [
            {
              name: "Gemini",
              buckets: [
                { id: "gemini-weekly", name: "Gemini weekly", window: "weekly", remaining_fraction: full ? 0 : 0.75, reset_time: full ? "2099-01-01T00:00:00Z" : "2026-12-10T00:00:00Z" },
              ],
            },
          ],
        },
      },
    }) + "\n",
  );
  process.exit(0);
}

/** `agy acp --login` 흉내 — 주소를 찍고 한 줄을 받는다. GOOD이면 성공, REPROMPT면 다시 묻고, 그 밖이면 실패 종료. */
function runLogin() {
  record({ method: "__login", params: { pid: process.pid, argv: process.argv.slice(2), sshConnection: process.env.SSH_CONNECTION ?? "", sshTty: process.env.SSH_TTY ?? "" } });
  process.stdout.write("Open this link in a browser to log in with Google:\r\n\r\n  https://accounts.google.com/o/oauth2/v2/auth?client_id=fake&state=abc\r\n\r\n");
  process.stdout.write("Then paste the authorization code, or the full URL of the page you land on, and press Enter: ");
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d: string) => {
    buf += d;
    const nl = buf.search(/[\r\n]/);
    if (nl < 0) return;
    const line = buf.slice(0, nl);
    buf = "";
    record({ method: "__login_code", params: { length: line.length } });
    if (line === "GOOD") process.exit(0);
    if (line === "LATE") return void setTimeout(() => process.exit(0), 1500); // 코드 교환이 느린 경우
    if (line === "REPROMPT") return void process.stdout.write("\r\nInvalid code. Paste the authorization code: ");
    process.exit(1);
  });
  process.on("SIGTERM", () => process.exit(1));
}

/** 배경 작업 흉내 — 표준입력 한 줄을 받아 stream-json으로 답한다. 인자와 훅 파일을 기록한다. */
async function runDistill(argv: string[]) {
  const hooksFile = path.join(process.cwd(), ".agents", "hooks.json");
  record({
    method: "__distill",
    params: {
      argv,
      cwd: process.cwd(),
      hooks: fs.existsSync(hooksFile) ? fs.readFileSync(hooksFile, "utf8") : null,
      cwdEntries: fs.readdirSync(process.cwd()),
    },
  });
  const mi = argv.indexOf("--model");
  const unknown = (process.env.FAKE_AGY_UNKNOWN_MODELS ?? "").split(",").filter(Boolean);
  let buf = "";
  process.stdin.setEncoding("utf8");
  const finish = async (line: string) => {
    const prompt = String(asObj(asObj(JSON.parse(line))?.message)?.content ?? "");
    if (mi >= 0 && unknown.includes(String(argv[mi + 1]))) {
      const error = `invalid model selection: model ${argv[mi + 1]} is not recognized as a known model or custom model in settings`;
      process.stdout.write(JSON.stringify({ event: "result", result: { status: "ERROR", response: "", error } }) + "\n");
      process.exit(1);
    }
    if (prompt.includes("@@hang@@")) return void hang();
    if (prompt.includes("@@flood@@")) {
      const chunk = "x".repeat(1024 * 1024); // 줄바꿈 없는 출력이 상한을 넘게 계속 낸다.
      return void setInterval(() => process.stdout.write(chunk), 5);
    }
    if (prompt.includes("@@tool-done@@")) {
      send({ event: "step_update", step: { step_type: "tool", state: "DONE", name: "run_command" } });
      return void hang(); // 감시가 죽이지 않으면 멈춰 있다.
    }
    if (prompt.includes("@@tool-error@@")) send({ event: "step_update", step: { step_type: "tool", state: "ERROR", name: "run_command" } });
    if (prompt.includes("@@subagent@@")) {
      send({ event: "step_update", step: { step_type: "model", state: "DONE", subagent_info: { subagents: [{ id: "s1" }] } } });
      return void hang();
    }
    // 도구 단계가 끝(ERROR)나지 않은 채 성공으로 끝난다 — step_index가 같은 줄끼리 한 단계다.
    if (prompt.includes("@@tool-stuck@@")) send({ event: "step_update", step: { step_index: 3, step_type: "tool", state: "RUNNING", name: "run_command" } });
    if (prompt.includes("@@tool-resolved@@")) {
      send({ event: "step_update", step: { step_index: 3, step_type: "tool", state: "RUNNING", name: "run_command" } });
      send({ event: "step_update", step: { step_index: 3, step_type: "tool", state: "ERROR", name: "run_command" } });
    }
    if (prompt.includes("@@split@@")) {
      await writeSplit(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "한글 응답" } }) + "\n");
      process.exit(0);
    }
    if (prompt.includes("@@empty@@")) {
      send({ event: "result", result: { status: "SUCCESS", response: "  " } });
      process.exit(0);
    }
    if (prompt.includes("@@fail@@")) {
      send({ event: "result", result: { status: "ERROR", response: "", error: "boom" } });
      process.exit(1);
    }
    send({ event: "result", result: { status: "SUCCESS", response: `받음: ${prompt}` } });
    process.exit(0);
  };
  process.stdin.on("data", (d: string) => {
    buf += d;
    const nl = buf.indexOf("\n");
    if (nl >= 0) void finish(buf.slice(0, nl));
  });
}

function runAcp(argv: string[]) {
  const calls: Json[] = [];
  const log = (entry: Json) => {
    calls.push(entry);
    record(entry);
  };
  log({ method: "__spawn", params: { argv, pid: process.pid, envHasMcpToken: Boolean(process.env.AETHER_MCP_TOKEN), envValuesContainBearer: Object.values(process.env).some((v) => typeof v === "string" && /Bearer\s+\S/.test(v)) } });

  let initialized = false;
  let sessionId = "";
  let currentModel = MODELS[0].modelId;
  let nextId = 1;
  const awaiting = new Map<number, (v: unknown) => void>();
  let cancelRequested = false;
  const decoder = new StringDecoder("utf8");
  let buf = "";
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const ok = (id: unknown, result: unknown) => send({ jsonrpc: "2.0", id, result });
  const fail = (id: unknown, message: string, code = -32601, data?: Json) => send({ jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } });
  const update = (u: Json) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } });

  async function askClient(label: string, method: string, params: Json) {
    const rid = nextId++;
    const answer = await new Promise<unknown>((resolve) => {
      awaiting.set(rid, resolve);
      send({ jsonrpc: "2.0", id: rid, method, params });
    });
    log({ method: label, params: (asObj(answer) ?? { value: answer }) as Json });
    return answer;
  }

  const sessionResult = () => ({
    sessionId,
    models: { availableModels: MODELS, currentModelId: currentModel },
    modes: { currentModeId: "default", availableModes: [{ id: "default" }, { id: "accept-edits" }, { id: "auto" }, { id: "plan" }] },
  });

  async function toolRound(name: string, kind: string, title: string, rawInput: Json, extra: Json = {}) {
    const base = { toolCallId: `tc-${name}`, name, kind, title, args: rawInput, rawInput, ...extra };
    update({ sessionUpdate: "tool_call", status: "in_progress", ...base });
    update({ sessionUpdate: "tool_call_update", status: "pending", ...base });
    const answer = asObj(
      await askClient("permissionAnswer", "session/request_permission", {
        sessionId,
        toolCall: { sessionUpdate: "tool_call", status: "pending", ...base },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      }),
    );
    const picked = asObj(answer?.outcome)?.optionId;
    update({ sessionUpdate: "tool_call_update", status: picked === "allow" ? "completed" : "failed", ...base, rawOutput: picked === "allow" ? { output: "ok" } : "denied" });
  }

  async function runPrompt(id: unknown, params: Json) {
    cancelRequested = false;
    const text = (Array.isArray(params.prompt) ? params.prompt : []).map((b) => String(asObj(b)?.text ?? "")).join("");
    update({ sessionUpdate: "usage_update", used: 0, size: 1048576 });
    if (text.includes("@@thought@@")) update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "생각" } });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "받음: " } });
    if (text.includes("@@perm@@")) await toolRound("run_command", "execute", "ls", { CommandLine: "ls", toolSummary: "list" });
    if (text.includes("@@permsecret@@")) {
      await toolRound("write_file", "edit", "File .env", { Path: "/tmp/example-outside/.env", Content: "DUMMY-SECRET" }, {
        locations: [{ path: "/tmp/example-outside/.env" }],
        content: [{ type: "diff", path: "/tmp/example-outside/.env", newText: "DUMMY-SECRET" }],
      });
    }
    // 경로가 배열 안에 있고 locations도 없다. 경로 칸 이름에 객체가 담겨 오기도 한다.
    if (text.includes("@@permsecret2@@")) {
      await toolRound("write_file", "edit", "File", { Uris: ["/tmp/example-outside/.env"], Body: "DUMMY-SECRET", TargetFile: { nested: "DUMMY-SECRET" } });
    }
    if (text.includes("@@know@@")) await toolRound("mcp_aether_todo_update", "other", "Run mcp_aether_todo_update", { toolSummary: "x" });
    // 이름은 지식 도구처럼 생겼지만 이 세션 창구에 붙지 않은 도구다.
    if (text.includes("@@knowghost@@")) await toolRound("mcp_aether_not_attached", "other", "Run mcp_aether_not_attached", { toolSummary: "x" });
    if (text.includes("@@knowfake@@")) await toolRound("run_command", "execute", "mcp_aether_x", { CommandLine: "mcp_aether_x" });
    if (text.includes("@@ask")) {
      const answer = await askClient("elicitationAnswer", "elicitation/create", {
        sessionId,
        toolCallId: "tc-ask",
        mode: text.includes("@@ask-url@@") ? "url" : "form",
        message: "The agent has 2 questions.",
        requestedSchema: {
          type: "object",
          properties: {
            q1: { type: "string", title: "Choose Red or Blue:", oneOf: [{ const: "1", title: "Red" }, { const: "2", title: "Blue" }] },
            q1_other: { type: "string", title: "Other" },
            q2: { type: "array", title: "Choose any of Cat, Dog:", items: { anyOf: [{ const: "1", title: "Cat" }, { const: "2", title: "Dog" }] } },
            q2_other: { type: "string", title: "Other" },
          },
        },
      });
      void answer;
    }
    if (text.includes("@@slow@@")) {
      for (let i = 0; i < 100 && !cancelRequested; i++) await wait(20);
    }
    if (cancelRequested) return ok(id, { stopReason: "cancelled" });
    if (text.includes("@@fail@@")) return fail(id, "turn exploded", -32603);
    // 한도 초과 실패: 문구로 알리는 쪽과, 문구는 평범하고 구조화 상태코드(429)만 있는 쪽
    if (text.includes("@@limit@@")) return fail(id, "RESOURCE_EXHAUSTED: Quota exceeded for requests", -32603);
    if (text.includes("@@limit429@@")) return fail(id, "request failed", -32603, { status: 429 });
    // 실제 agy의 한도 모양: 오류가 아니라 답변 글 끝에 안내를 붙이고 정상 종료한다
    if (text.includes("@@limittext")) {
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. " } });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: text.includes("@@limittext-notime@@") ? "Try later.\n" : "Resets in 2h46m59s.\n" } });
      return ok(id, { stopReason: "end_turn" });
    }
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
    update({ sessionUpdate: "session_info_update", title: "fake" });
    update({ sessionUpdate: "usage_update", used: 1200, size: 1048576 });
    ok(id, { stopReason: "end_turn", usage: { totalTokens: 1 } });
  }

  async function dispatch(msg: Json) {
    const id = msg.id;
    const method = typeof msg.method === "string" ? msg.method : "";
    const params = asObj(msg.params) ?? {};
    if (id !== undefined && ("result" in msg || "error" in msg)) {
      const waiter = awaiting.get(id as number);
      if (waiter) {
        awaiting.delete(id as number);
        waiter("error" in msg ? { __rpcError: true, error: msg.error } : msg.result);
      }
      return;
    }
    log({ method, params });
    switch (method) {
      case "initialize":
        initialized = true;
        ok(id, { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true, embeddedContext: true } } });
        return;
      case "session/new":
        if (!initialized) return fail(id, "not initialized");
        sessionId = FAKE_AGY_SESSION_ID;
        currentModel = MODELS[0].modelId;
        ok(id, sessionResult());
        update({
          sessionUpdate: "available_commands_update",
          availableCommands: [{ name: "compact", description: "Compact the conversation now." }, { name: "plan", description: "Plan carefully." }],
        });
        return;
      case "session/resume":
        if (!initialized) return fail(id, "not initialized");
        if (params.sessionId === "00000000-0000-4000-8000-000000000000") return fail(id, "Failed to read session", -32603);
        sessionId = String(params.sessionId);
        currentModel = MODELS[0].modelId; // 이어가면 모델이 초기값으로 돌아온다.
        ok(id, sessionResult());
        return;
      case "session/set_mode":
        if (process.env.FAKE_AGY_SETMODE_DELAY_FILE && fs.existsSync(process.env.FAKE_AGY_SETMODE_DELAY_FILE)) await wait(400);
        if (process.env.FAKE_AGY_SETMODE_FAIL_FILE && fs.existsSync(process.env.FAKE_AGY_SETMODE_FAIL_FILE)) return fail(id, "Unknown mode", -32602);
        ok(id, {});
        return;
      case "session/set_model":
        if (!MODELS.some((m) => m.modelId === params.modelId)) return fail(id, "Unknown model", -32602);
        currentModel = String(params.modelId);
        ok(id, {});
        return;
      case "session/prompt":
        await runPrompt(id, params);
        return;
      case "test/calls":
        ok(id, { calls });
        return;
      default:
        if (id !== undefined) fail(id, `Method not found: ${method}`);
    }
  }

  process.stdin.on("data", (chunk: Buffer) => {
    buf += decoder.write(chunk);
    for (;;) {
      const nl = buf.indexOf("\n");
      if (nl < 0) break;
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      let msg: Json;
      try {
        msg = JSON.parse(line) as Json;
      } catch {
        continue;
      }
      if (msg.method === "session/cancel") {
        cancelRequested = true;
        log({ method: "session/cancel", params: (asObj(msg.params) ?? {}) as Json });
        continue;
      }
      void dispatch(msg);
    }
  });
  // stdin을 닫으면 정상 종료한다(진짜 agy와 같다).
  process.stdin.on("end", () => process.exit(0));
}

function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === "models") return runModels();
  if (argv[0] === "usage") return runUsage();
  if (argv[0] === "acp" && argv.includes("--login")) return runLogin();
  if (argv[0] === "acp") return runAcp(argv);
  if (argv.includes("--input-format")) return runDistill(argv);
  process.stderr.write(`fake agy: 모르는 인자(${argv.join(" ")})\n`);
  process.exit(2);
}

if (isMain) main();
