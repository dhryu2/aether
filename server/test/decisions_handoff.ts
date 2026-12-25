/**
 * 사람이 정한 결정 모으기와 인계서에 싣기 — 모델 호출 0.
 * 질문 카드와 브리프 질문지의 답, 되돌린 구간, 같은 질문의 최신 답, 건수와 글자 상한, 인계서 포함, API를 본다.
 */
import assert from "node:assert";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AetherEvent } from "../types";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-decisions-data-")));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-decisions-root-")));
process.env.AETHER_DATA_DIR = DATA;
process.env.AETHER_PROJECT_ROOT = ROOT;

const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("decisions_handoff");
const store = await import("../sessions/persistence");
const { DECISIONS_MAX, DECISIONS_TEXT_MAX, extractSessionDecisions, formatDecisions } = await import("../sessions/decisions");
const { HANDOFF_TEXT_MAX, skeletonHandoff, withHandoffFrame } = await import("../sessions/handoff");
const { buildQuestionnaireAnswerText } = await import("../agent-brief/questionnaire");
const { setLocale } = await import("../i18n");
const express = (await import("express")).default;
const { sessionsRouter } = await import("../routes/sessions");

let pass = 0;
let fail = 0;
function eq(name: string, actual: unknown, expected: unknown) {
  try {
    assert.deepStrictEqual(actual, expected);
    console.log(`  ✅ ${name}`);
    pass++;
  } catch {
    console.log(`  ❌ ${name} — ${JSON.stringify({ actual, expected })?.slice(0, 600)}`);
    fail++;
  }
}

/** 순번과 시각을 차례로 붙인다. */
const T0 = new Date(2026, 0, 2, 12).getTime();
const log = (...events: object[]) => events.map((e, i) => ({ seq: i + 1, ts: T0 + i, ...e }) as unknown as AetherEvent);
const ask = (id: string, ...questions: string[]) => ({ kind: "question_request", req: { id, createdAt: 1, questions: questions.map((question) => ({ question, options: [{ label: "가" }, { label: "나" }] })) } });
const answer = (id: string, ...answers: string[][]) => ({ kind: "question_resolved", id, answered: true, answers });
const say = (text: string, extra: object = {}) => ({ kind: "user_msg", text, ...extra });
const { claudeCodec } = await import("../sessions/codec/claude");
const { codexCodec, codexCodecFor } = await import("../sessions/codec/codex");
const { grokCodec } = await import("../sessions/codec/grok");
const { antigravityCodec } = await import("../sessions/codec/antigravity");
const CODECS = { claude: claudeCodec, codex: codexCodec, ollama: codexCodecFor("ollama"), grok: grokCodec, antigravity: antigravityCodec };
const pairs = (events: AetherEvent[], hidden: { after: number; until: number }[] = []) => extractSessionDecisions(events, hidden, claudeCodec).map((d) => [d.question, d.answer, d.source, d.seq]);

console.log("\n=== 질문 카드와 질문지 ===");
const questions = [
  { id: "q1", text: "저장소는 무엇으로 할까요?", kind: "single" as const, options: [{ label: "SQLite" }, { label: "파일" }], recommended: "SQLite" },
  { id: "q2", text: "비율은 1: 2로 둘까요?", kind: "text" as const },
  { id: "q3", text: "이름", kind: "text" as const },
  { id: "q4", text: "건너뛴 질문?", kind: "text" as const },
];
const answers = { q1: { chosen: ["SQLite"], note: "가볍게" }, q2: { custom: "네: 그렇게" }, q3: { custom: "첫 줄\n둘째 줄" }, q4: { skipped: true } };
const sheet = { kind: "questionnaire", id: "s1", sourceSeq: 1, sourcePart: 0, questions };
const text = buildQuestionnaireAnswerText(questions as never, answers as never);
const mixed = log(ask("c1", "어디에 둘까요?", "여러 개?"), answer("c1", ["서버"], ["가", "나"]), sheet, say(text, { questionnaireAnswer: { id: "s1", answers } }));
for (const [name, codec] of Object.entries(CODECS)) {
  eq(`${name}: 질문 카드와 질문지의 답을 최신부터`, extractSessionDecisions(mixed, [], codec).map((d) => [d.question, d.answer, d.source, d.seq, d.at]), [
    ["이름", "첫 줄 둘째 줄", "brief", 4, T0 + 3],
    ["비율은 1: 2로 둘까요?", "네: 그렇게", "brief", 4, T0 + 3],
    ["저장소는 무엇으로 할까요?", "SQLite (덧붙임: 가볍게)", "brief", 4, T0 + 3],
    ["여러 개?", "가, 나", "question_card", 2, T0 + 1],
    ["어디에 둘까요?", "서버", "question_card", 2, T0 + 1],
  ]);
}
const typed = pairs(log(say(text)));
eq("카드 기록 없이 글만 있어도 같은 질문을 찾는다", typed.map((d) => d[0]), ["이름", "비율은 1: 2로 둘까요?", "저장소는 무엇으로 할까요?"]);
eq("글에서 읽은 답(추천 표시는 뺀다)", typed.map((d) => d[1]), ["첫 줄 둘째 줄", "네: 그렇게", "SQLite / 덧붙임: 가볍게"]);
setLocale("en");
const enText = buildQuestionnaireAnswerText(questions as never, answers as never);
setLocale("ko");
eq("영어로 쓴 답 글도 읽는다", pairs(log(say(enText))).map((d) => d[0]), typed.map((d) => d[0]));
eq("보통 글과 Aether가 대신 보낸 글은 결정이 아니다", pairs(log(say("1. 이름: 값"), say(text, { sentBy: "aether" }))), []);
eq("답하지 않고 닫은 카드는 결정이 아니다", pairs(log(ask("c", "질문?"), { kind: "question_resolved", id: "c", answered: false }, ask("d", "빈 답?"), answer("d", []))), []);

console.log("\n=== 최신 답과 되돌린 구간 ===");
const again = log(ask("a", "색은?"), answer("a", ["파랑"]), ask("b", "크기는?"), answer("b", ["크게"]), ask("c", " 색은? "), answer("c", ["빨강"]));
eq("같은 질문은 마지막 답만 남고 맨 위로 온다", pairs(again), [["색은?", "빨강", "question_card", 6], ["크기는?", "크게", "question_card", 4]]);
eq("되돌린 답은 빠지고 그 앞의 답이 남는다", pairs(again, [{ after: 4, until: 6 }]), [["크기는?", "크게", "question_card", 4], ["색은?", "파랑", "question_card", 2]]);

console.log("\n=== 상한 ===");
const many = extractSessionDecisions(log(...Array.from({ length: 20 }, (_, i) => [ask(`m${i}`, `질문 ${i}?`), answer(`m${i}`, [`답 ${i}`])]).flat()), [], claudeCodec);
eq("최신 15건까지", [many.length, many[0].question, many[14].question], [DECISIONS_MAX, "질문 19?", "질문 5?"]);
const long = extractSessionDecisions(log(...Array.from({ length: 15 }, (_, i) => [ask(`l${i}`, `긴 질문 ${i}? ${"가".repeat(500)}`), answer(`l${i}`, ["나".repeat(900)])]).flat()), [], claudeCodec);
eq("글로 펴도 3,000자를 넘지 않는다", [formatDecisions(long).length <= DECISIONS_TEXT_MAX, long.length > 0, long[0].question.startsWith("긴 질문 14?")], [true, true, true]);
eq("한 줄에 질문, 답, 출처, 날짜", formatDecisions([{ seq: 7, at: T0, question: "색은?", answer: "빨강", source: "question_card" }]), "- 색은? → 빨강 [질문 카드 #7, 2026-01-02]");

console.log("\n=== 인계서 ===");
const decisions = extractSessionDecisions(again, [], claudeCodec);
const input = { name: "n", id: "12345678-aaaa", cwd: "/repo/alpha", reason: "r", userTexts: [], todo: null, files: [], gitChanges: null };
const skel = skeletonHandoff({ ...input, decisions });
eq("뼈대 인계서에 절이 들어간다", [skel.includes("사람이 정한 결정 (출처 포함, 최신순)\n- 색은? → 빨강 [질문 카드 #6"), skel.includes("파랑")], [true, false]);
eq("결정이 없으면 절도 없다", skeletonHandoff({ ...input, decisions: [] }).includes("사람이 정한 결정"), false);
const framed = withHandoffFrame("본문", { focus: "다음 일", name: "이름", id: "abc", decisions });
eq("AI가 쓴 인계서에도 결정이 원문으로 붙는다", [framed.includes("본문"), framed.includes("- 크기는? → 크게 [질문 카드 #4")], [true, true]);
const big = withHandoffFrame("x".repeat(70_000), { name: "이름", id: "abc", decisions: long });
eq("전체 60,000자를 지키고 결정은 잘리지 않는다", [big.length <= HANDOFF_TEXT_MAX, big.includes(formatDecisions(long))], [true, true]);

console.log("\n=== GET /api/sessions/:id/decisions ===");
const id = randomUUID();
fs.mkdirSync(path.join(DATA, id), { recursive: true });
fs.writeFileSync(path.join(DATA, id, "meta.json"), JSON.stringify({ id, cwd: ROOT, provider: "codex", name: "잠든 세션", createdAt: T0, hiddenRanges: [{ after: 4, until: 6 }] }));
for (const e of again) store.appendEvent(id, e as never);
sessionManager.restoreFromDisk();
const app = express();
app.use("/api/sessions", sessionsRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const call = async (sid: string) => {
  const r = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/sessions/${sid}/decisions`);
  return { status: r.status, json: (await r.json()) as any };
};
const got = await call(id);
eq("잠든 세션도 되돌린 구간을 빼고 답한다", [got.status, got.json.decisions.map((d: any) => [d.question, d.answer, d.seq])], [200, [["크기는?", "크게", 4], ["색은?", "파랑", 2]]]);
eq("없는 세션은 404", (await call(randomUUID())).status, 404);

server.close();
console.log(`\n${fail === 0 ? "✅" : "❌"} decisions_handoff: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
