/**
 * Antigravity codec·정규화·저장 축소 검증 — 모델 호출 0.
 * 골든 입력은 fixtures/antigravity_events.jsonl(실측 알림을 예시 경로로 바꾼 것).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.AETHER_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "aether-agycodec-"));
process.env.AETHER_PERSIST_MAX_FIELD_CHARS = "256";

const { antigravityCodec } = await import("../sessions/codec/antigravity");
const { toolKindOf } = await import("../sessions/normalize/antigravity");
type AetherEvent = import("../types").AetherEvent;

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 500)}`}`);
  cond ? pass++ : fail++;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixture = fs.readFileSync(path.join(HERE, "fixtures", "antigravity_events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as AetherEvent);
const bySeq = new Map(fixture.map((e) => [e.seq, e]));

/** 정규화 사건을 한 줄 글로 줄인다(골든 비교용). */
function proj(ev: AetherEvent): string[] {
  return antigravityCodec.normalize(ev).map((a) => {
    switch (a.type) {
      case "user_text": return `user_text:${a.text}`;
      case "turn_started": return "turn_started";
      case "turn_completed": return `turn_completed:${a.status}${a.error ? `:${a.error}` : ""}`;
      case "usage_update": return `usage:${a.totalTokens}/${a.maxTokens}`;
      case "tool_call": return `tool_call:${a.toolId}:${a.name}:${a.toolKind}:${a.target}${a.paths ? `:${a.paths.join("|")}` : ""}`;
      case "tool_result": return `tool_result:${a.toolId}:${a.isError ? "error" : "ok"}:${a.output.slice(0, 24)}`;
      case "reasoning": return `reasoning:${a.text.slice(0, 12)}`;
      case "text_delta": return `text_delta:${a.text}`;
      case "text": return `text:${a.text}`;
      case "provider_notice": return `notice:${a.kind}:${a.detail}`;
      default: return a.type;
    }
  });
}

// ── 골든(정규화) ──
const golden: Record<number, string[]> = {
  1: ["user_text:secret_number 도구를 불러"],
  2: ["turn_started"],
  3: ["usage:0/1048576"],
  4: [],
  5: ["tool_call:call_example_a:mcp_aether_secret_number:mcp:mcp_aether_secret_number"],
  6: [],
  7: ['tool_result:call_example_a:error:permission check failed '],
  8: ["tool_call:call_example_b:write_file:file_change:/repo/alpha/allowed.txt:/repo/alpha/allowed.txt"],
  9: [],
  10: ["tool_result:call_example_b:ok:completed"],
  11: ["tool_result:call_example_c:error:permission check failed "],
  13: ["text_delta:DONE"],
  15: ["text:DONE"],
  16: ["turn_completed:ok"],
  17: ["turn_completed:interrupted"],
  18: ["turn_completed:failed:agy가 예기치 않게 종료됐다"],
  19: ["notice:error:연결이 끊겼다"],
};
for (const [seq, expected] of Object.entries(golden)) {
  const got = proj(bySeq.get(Number(seq))!);
  check(JSON.stringify(got) === JSON.stringify(expected), `골든 seq=${seq}`, { got, expected });
}
check(proj(bySeq.get(12)!)[0]?.startsWith("reasoning:") && proj(bySeq.get(14)!)[0]?.startsWith("reasoning:"), "골든: 생각 청크와 모은 생각이 reasoning이다");
check(fixture.every((e) => antigravityCodec.normalize(e).every((a) => a.provider === "antigravity")), "모든 사건의 provider가 antigravity다");
check(fixture.flatMap((e) => antigravityCodec.normalize(e)).filter((a) => a.type === "tool_result").length === 3, "진행 중 갱신(pending·in_progress)은 결과를 내지 않는다");
check(
  fixture.every((e) => {
    const parts = antigravityCodec.normalize(e).map((a) => a.part);
    return new Set(parts).size === parts.length;
  }),
  "한 원본에서 나온 사건의 part가 겹치지 않는다",
);
check(antigravityCodec.normalize({ seq: 1, ts: 1, kind: "antigravity", msg: { method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "x", name: "run_command", kind: "execute", title: "ls", args: { CommandLine: "ls" }, rawInput: { CommandLine: "ls" } } } } } as unknown as AetherEvent)
  .some((a) => a.type === "tool_call" && a.target === "ls" && a.input?.command === "ls"), "대문자 인자(CommandLine)에 카드가 읽는 command 이름을 덧붙인다");

// ── 도구 종류 ──
check(toolKindOf("run_command", "execute") === "bash" && toolKindOf("write_file", "edit") === "file_change" && toolKindOf("read_file", "read") === "file_read", "kind로 도구 종류를 가른다");
check(toolKindOf("mcp_aether_x", "other") === "mcp" && toolKindOf("invoke_subagent", "other") === "task" && toolKindOf("search_web", "other") === "web" && toolKindOf("zzz") === "other", "kind가 other면 이름 규칙으로 가른다");

// ── codec 판정 ──
const raw = (msg: unknown) => ({ seq: 1, ts: 1, kind: "antigravity", msg }) as unknown as AetherEvent;
const up = (u: Record<string, unknown>) => raw({ method: "session/update", params: { update: u } });
check(antigravityCodec.provider === "antigravity", "codec이 자기 provider를 밝힌다");
check(antigravityCodec.endsTurn(raw({ method: "session/prompt_result", params: { stopReason: "end_turn" } })) && !antigravityCodec.endsTurn(up({ sessionUpdate: "agent_message_chunk" })), "prompt_result만 턴 종료다");
check(["agent_message_chunk", "agent_thought_chunk", "user_message_chunk"].every((k) => antigravityCodec.isLiveOnly(up({ sessionUpdate: k }))) && !antigravityCodec.isLiveOnly(up({ sessionUpdate: "agent_message" })), "청크는 라이브 전용이고 모은 글은 아니다");
check(antigravityCodec.isAuthExpired(raw({ method: "error", params: { message: "OAuth token has expired" } })) && !antigravityCodec.isAuthExpired(raw({ method: "session/prompt_result", params: { stopReason: "end_turn" } })), "만료 문구만 인증 만료다");
check(!antigravityCodec.endsTurn({} as AetherEvent) && !antigravityCodec.isLiveOnly({} as AetherEvent), "손상된 줄에도 안전하다");

// ── 한도 오류 ──
const norm = (msg: unknown) => antigravityCodec.normalize(raw(msg));
const quotaText = "429 RESOURCE_EXHAUSTED: Quota exceeded for requests";
const errNotice = norm({ method: "error", params: { message: quotaText, resetsAt: 1_800_000_000_000 } });
check(errNotice.length === 1 && errNotice[0].type === "provider_notice" && errNotice[0].kind === "rate_limit" && errNotice[0].severity === "blocked" && errNotice[0].resetsAt === 1_800_000_000_000, "error 통지의 한도 문구는 막힘 한도 알림이고 리셋 시각을 싣는다", errNotice);
const failedTurn = norm({ method: "session/prompt_result", params: { stopReason: "failed", error: "rate limit reached" } });
check(failedTurn.length === 2 && failedTurn[0].type === "provider_notice" && failedTurn[0].kind === "rate_limit" && failedTurn[1].type === "turn_completed", "한도로 실패한 턴은 한도 알림이 turn_completed보다 앞선다", failedTurn);
const plainErr = norm({ method: "error", params: { message: "connection reset" } });
check(plainErr.length === 1 && plainErr[0].type === "provider_notice" && plainErr[0].kind === "error", "한도가 아닌 오류는 그대로 error 알림이다", plainErr);
check(norm({ method: "session/prompt_result", params: { stopReason: "failed", error: "boom" } }).length === 1, "한도가 아닌 실패 턴에는 알림을 덧붙이지 않는다");

// 확대한 한도 문구와 구조화 상태코드, 그리고 오탐 방지
for (const text of ["Too many requests, slow down", "Usage limit reached for gemini", "Model capacity exhausted: no capacity", "You are out of your daily quota", "Quota will reset in 3 hours", "HTTP 429 from upstream", "status code: 429"]) {
  const out = norm({ method: "session/prompt_result", params: { stopReason: "failed", error: text } });
  check(out.length === 2 && out[0].type === "provider_notice" && out[0].kind === "rate_limit", `한도 문구로 본다: ${text}`, out);
}
const byStatus = norm({ method: "session/prompt_result", params: { stopReason: "failed", error: "request failed", errorStatus: 429, resetsAt: 1_800_000_000_000 } });
check(byStatus.length === 2 && byStatus[0].type === "provider_notice" && byStatus[0].kind === "rate_limit" && byStatus[0].resetsAt === 1_800_000_000_000, "문구가 평범해도 구조화 상태코드 429면 한도 알림이고 시각을 싣는다", byStatus);
check(norm({ method: "session/prompt_result", params: { stopReason: "failed", error: "line 429 failed" } }).length === 1, "문장 속 숫자 429는 한도가 아니다");
check(norm({ method: "session/prompt_result", params: { stopReason: "failed", error: "request failed", errorStatus: 500 } }).length === 1, "429가 아닌 상태코드는 한도가 아니다");

// ── 답변 글 끝의 한도 안내 ──
{
  const { antigravityLimitLine } = await import("../providers/antigravity/usage");
  const NOW = 1_800_000_000_000;
  const REAL = "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in ";
  const line = (t: string) => antigravityLimitLine(t, NOW);
  check(line(`\n${REAL}20m14s.\n`)?.resetsAt === NOW + (20 * 60 + 14) * 1000, "안내만 온 답변에서 풀리는 시각을 읽는다");
  check(line(`긴 답변입니다.\n${REAL}91h3m14s.\n`)?.resetsAt === NOW + (91 * 3600 + 3 * 60 + 14) * 1000, "긴 답변 끝에 붙은 안내도 읽는다");
  check(line("⚠ Usage limit reached for this model. Resets in 1d 2h.")?.resetsAt === NOW + 26 * 3_600_000, "문구가 조금 바뀌어도 한도로 본다");
  const words = line(`${REAL}2 hours 46 minutes.`);
  check(!!words && words.resetsAt === undefined, "모르는 시간 표기는 일부만 읽지 않고 시각 없이 한도로 본다", words);
  for (const t of ["", "작업을 마쳤습니다.", "Claude는 usage limit에 걸리면 quota reset 시각을 알려 줍니다.", `${REAL}20m14s.\n위 문구가 나오면 한도에 걸린 것입니다.`, "⚠ 테스트를 먼저 돌려 주세요."]) {
    check(line(t) === undefined, `정상 답변은 한도가 아니다: ${t.slice(0, 30)}`);
  }
}

// ── 풀리는 시각 고르기 ──
{
  const { antigravityLimitResetsAt } = await import("../providers/antigravity/usage");
  const NOW = Date.parse("2026-12-01T00:00:00Z");
  const iso = (d: string) => new Date(Date.parse(d)).toISOString();
  const w = (group: string, utilization: number, resetsAt: string | null) => ({ key: `${group}-${utilization}`, group, utilization, resetsAt: resetsAt ? iso(resetsAt) : null });
  const at = (ws: ReturnType<typeof w>[], model?: string) => antigravityLimitResetsAt(ws, model, NOW);
  check(at([w("Gemini", 100, "2026-12-05T00:00:00Z"), w("Gemini", 100, "2026-12-03T00:00:00Z")], "gemini-3-pro") === Date.parse("2026-12-05T00:00:00Z"), "100% 창이 여럿이면 가장 늦게 풀리는 시각");
  check(at([w("Gemini", 100, "2026-12-05T00:00:00Z"), w("Claude", 100, "2026-12-09T00:00:00Z")], "Claude Sonnet 4") === Date.parse("2026-12-09T00:00:00Z"), "현재 모델과 이름이 겹치는 그룹을 우선한다");
  check(at([w("Gemini", 100, "2026-11-30T00:00:00Z")], "gemini-3-pro") === undefined, "이미 지난 시각은 쓰지 않는다");
  check(at([w("Gemini", 40, "2026-12-04T00:00:00Z"), w("Gemini", 60, "2026-12-02T00:00:00Z"), w("Claude", 100, "2026-12-09T00:00:00Z")], "gemini-3-pro") === Date.parse("2026-12-02T00:00:00Z"), "그룹이 정해졌고 100% 창이 없으면 그 그룹의 가장 이른 미래 시각");
  check(at([w("Gemini", 40, "2026-12-04T00:00:00Z")], undefined) === undefined, "그룹을 모르는데 100% 창도 없으면 시각을 지어내지 않는다");
  check(at([w("Gemini", 100, "2026-12-05T00:00:00Z")], undefined) === Date.parse("2026-12-05T00:00:00Z"), "그룹을 몰라도 100% 창이 있으면 그 시각을 쓴다");
  // 실측한 그룹 이름("Gemini Models", "Claude and GPT models")과 실제 모델 ID 형태
  const real = [w("Gemini Models", 100, "2026-12-05T00:00:00Z"), w("Claude and GPT models", 100, "2026-12-09T00:00:00Z")];
  const T_GEMINI = Date.parse("2026-12-05T00:00:00Z");
  const T_3P = Date.parse("2026-12-09T00:00:00Z");
  check(at(real, "gemini-3.1-pro") === T_GEMINI && at(real, "gemini-neon-medium") === T_GEMINI, "Gemini 모델 ID는 Gemini Models 그룹의 시각을 고른다");
  check(at(real, "claude-sonnet-5-5") === T_3P && at(real, "gpt-oss-120b") === T_3P, "Claude·GPT 모델 ID는 Claude and GPT models 그룹의 시각을 고른다");
  check(at([w("Gemini Models", 100, "2026-12-05T00:00:00Z"), w("Claude and GPT models", 30, "2026-12-03T00:00:00Z")], "claude-sonnet-5-5") === Date.parse("2026-12-03T00:00:00Z"), "자기 그룹이 100%가 아니면 다른 그룹의 100%를 따라가지 않는다");
  check(at([w("Gemini Models", 100, "2026-12-05T00:00:00Z")], "mystery-model") === T_GEMINI, "어느 그룹에도 안 맞으면 전체 창에서 100% 창을 쓴다");
  check(at([], "gemini") === undefined && at([w("Gemini", 100, null)], "gemini") === undefined, "창이 없거나 시각이 없으면 undefined");
}

// ── 파일 변경 조각 ──
const WRITE = { toolCallId: "w1", name: "write_file", kind: "edit", args: { Path: "/repo/alpha/a.txt", Content: "hello" }, rawInput: { Path: "/repo/alpha/a.txt", Content: "hello" } };
const edits = (u: Record<string, unknown>) => antigravityCodec.fileEdits(up({ sessionUpdate: "tool_call_update", ...u }));
check(JSON.stringify(edits({ ...WRITE, status: "completed", content: [{ type: "diff", path: "/repo/alpha/a.txt", newText: "hello" }] })) === JSON.stringify([{ toolId: "w1", path: "/repo/alpha/a.txt", after: "hello", isCreate: true }]), "완료된 새 파일은 diff 블록에서 만든다");
check(JSON.stringify(edits({ ...WRITE, status: "completed", content: [{ type: "diff", path: "/repo/alpha/a.txt", oldText: "a", newText: "b" }] })) === JSON.stringify([{ toolId: "w1", path: "/repo/alpha/a.txt", before: "a", after: "b" }]), "이전 글이 있으면 before와 after다");
check(JSON.stringify(edits({ ...WRITE, status: "completed" })) === JSON.stringify([{ toolId: "w1", path: "/repo/alpha/a.txt", after: "hello" }]), "diff가 없으면 Path와 Content(전체 쓰기)로 만든다");
check(edits({ ...WRITE, status: "in_progress", content: [{ type: "diff", path: "/repo/alpha/a.txt", newText: "hello" }] }).length === 0 && edits({ ...WRITE, status: "failed" }).length === 0, "진행 중이거나 실패한 호출은 세지 않는다(중복·거절 방지)");
check(antigravityCodec.fileEdits(up({ sessionUpdate: "tool_call", ...WRITE, status: "completed" })).length === 0, "tool_call 알림 자체는 조각을 내지 않는다");

// ── 저장 축소: 비밀 가림 ──
const SECRET = "EXAMPLE_SECRET_VALUE";
let seq = 0;
const ev = (u: Record<string, unknown>) => ({ ...(up(u) as object), seq: ++seq }) as AetherEvent;
function persisted(events: AetherEvent[], restore: AetherEvent[] = []): string {
  const f = antigravityCodec.persistFilter();
  for (const e of restore) f.restore(e);
  return JSON.stringify(events.map((e) => f.apply(e)));
}
const ENV = "/repo/alpha/.env";
const secretCall = (name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ev({ sessionUpdate: "tool_call", toolCallId: name, name, kind: "edit", title: "File", args, rawInput: args, ...extra });
const done = (id: string, extra: Record<string, unknown> = {}) =>
  ev({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", rawOutput: { output: SECRET }, content: [{ type: "content", content: { type: "text", text: SECRET } }], ...extra });

const written = persisted([secretCall("w", { Path: ENV, Content: SECRET, Nested: { deep: [SECRET] } }, { content: [{ type: "diff", path: ENV, oldText: SECRET, newText: SECRET }] })]);
check(!written.includes(SECRET), "비밀 파일에 쓰는 호출은 args와 rawInput과 중첩 값과 diff가 모두 가려진다", written);
check(written.includes(ENV), "경로는 남는다(어느 파일인지는 보인다)");
const named = persisted([secretCall("tc", { TargetFile: ENV, TargetContent: SECRET, ReplacementContent: SECRET, FileContent: SECRET })]);
check(!named.includes(SECRET) && named.includes(ENV), "이름에 target·file이 들어간 내용 칸도 비밀 경로 호출에서는 가려진다(경로 칸만 남는다)", named);
const inArray = persisted([secretCall("arr", { Paths: ["/repo/alpha/a.txt", ENV], Body: SECRET })]);
check(!inArray.includes(SECRET), "경로가 배열 안 문자열로 와도 비밀 경로로 판정해 내용을 가린다", inArray);
const viaUri = persisted([secretCall("uri", { Uri: "file:///repo/alpha/.env", Body: SECRET })]);
check(!viaUri.includes(SECRET) && viaUri.includes("file:///repo/alpha/.env"), "경로가 uri 칸으로 와도 판정하고, 그 문자열 값은 남긴다", viaUri);
const objectInPathKey = persisted([secretCall("obj", { AbsolutePath: ENV, TargetFile: { leaked: SECRET }, Files: [SECRET] })]);
check(!objectInPathKey.includes(SECRET), "비밀 호출에서 경로 칸에 객체·배열이 담겨도 남기지 않는다(문자열만 남긴다)", objectInPathKey);
const reading = persisted([secretCall("r", { AbsolutePath: ENV }), done("r")]);
check(!reading.includes(SECRET), "비밀 파일 읽기의 결과(rawOutput·content)가 가려진다", reading);
const viaCmd = persisted([secretCall("c", { CommandLine: "cat .env" }), done("c")]);
check(!viaCmd.includes(SECRET), "명령으로 비밀 파일을 읽어도 결과가 가려진다");
const viaLoc = persisted([ev({ sessionUpdate: "tool_call", toolCallId: "l", name: "x", args: {}, rawInput: {}, locations: [{ path: ENV }] }), done("l")]);
check(!viaLoc.includes(SECRET), "경로가 locations에만 있어도 결과가 가려진다");
const viaTitle = persisted([ev({ sessionUpdate: "tool_call", toolCallId: "t", name: "x", title: "File .env", args: {}, rawInput: {} }), done("t")]);
check(!viaTitle.includes(SECRET), "경로가 제목에만 있어도 결과가 가려진다");
const viaDiff = persisted([ev({ sessionUpdate: "tool_call_update", toolCallId: "d", status: "completed", kind: "edit", content: [{ type: "diff", path: ENV, newText: SECRET }] })]);
check(!viaDiff.includes(SECRET), "diff 블록 경로가 비밀이면 본문이 가려진다");
check(persisted([secretCall("n", { Path: "/repo/alpha/a.txt", Content: SECRET }), done("n")]).split(SECRET).length - 1 === 4, "일반 파일은 args·rawInput·rawOutput·content 어디서도 그대로 남는다");
check(!persisted([done("z")], [secretCall("z", { Path: ENV })]).includes(SECRET), "저장된 호출로 restore한 새 필터가 이어 온 결과를 가린다");
check(persisted([done("z2")], [secretCall("z2", { Path: "/repo/alpha/a.txt" })]).includes(SECRET), "일반 호출은 복원해도 결과가 남는다");
const longArg = persisted([secretCall("big", { Path: "/repo/alpha/a.txt", Content: "x".repeat(1000) })]);
check(longArg.length < 1100 && longArg.includes("…[Aether:"), "긴 인자는 args와 rawInput 모두 잘려 저장된다", longArg.length);
const perm = antigravityCodec.persistFilter().apply({ seq: 1, ts: 1, kind: "permission_request", req: { id: "p", toolUseID: "p", toolName: "edit", input: { Path: ENV, Content: SECRET }, createdAt: 1 } } as unknown as AetherEvent);
check(!JSON.stringify(perm).includes(SECRET) && JSON.stringify(perm).includes(ENV), "권한 요청 사건도 비밀 경로면 내용 칸이 가려진다", perm);

// ── 질문 도구는 질문 카드로만 보인다 ──
const normTypes = (u: Record<string, unknown>) => antigravityCodec.normalize(up(u)).map((e) => e.type);
check(normTypes({ sessionUpdate: "tool_call", toolCallId: "q1", name: "ask_question", kind: "other", status: "in_progress", rawInput: { questions: [] } }).length === 0 && normTypes({ sessionUpdate: "tool_call_update", toolCallId: "q1", name: "ask_question", status: "completed" }).length === 0, "ask_question 도구는 tool_call·tool_result를 내지 않는다(질문 카드가 대신한다)");
check(normTypes({ sessionUpdate: "tool_call", toolCallId: "q2", name: "ask_question_later", kind: "other", status: "in_progress" }).join() === "tool_call" && normTypes({ sessionUpdate: "tool_call", toolCallId: "q3", name: "run_command", kind: "execute", rawInput: { CommandLine: "ask_question" } }).join() === "tool_call", "이름 전체가 같을 때만 본다(부분 일치나 인자 문구는 보지 않는다)");

console.log(`\nantigravity_codec: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
