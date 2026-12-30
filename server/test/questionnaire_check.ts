/**
 * 질문지의 확인 항목(kind: "check") — 파싱, 답 검사, 답 글, 재전송 판정, 시스템 안내.
 * 모델은 부르지 않는다.
 */
import { setLocale } from "../i18n";
import {
  buildQuestionnaireAnswerText,
  parseQuestionnaire,
  questionnaireRetryVerdict,
  validateQuestionnaireAnswers,
} from "../agent-brief/questionnaire";
import { CHECK_CARD_NUDGE } from "../agent-brief/rules";
import { buildCommonSystemAppend } from "../sessions/injections";

let pass = 0;
let fail = 0;
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`  ${ok ? "✅" : "❌"} ${name}${ok ? "" : ` — ${JSON.stringify({ got, want }).slice(0, 300)}`}`);
  ok ? pass++ : fail++;
}
const parse = (questions: unknown[]) => {
  const r = parseQuestionnaire(JSON.stringify({ questions }));
  if (!r.ok) throw new Error(r.error);
  return r.questions;
};

setLocale("ko");
const qs = parse([{ id: "c1", text: "알림이 울리나?", kind: "check", options: [{ label: "모름" }], recommended: "모름" }]);
eq("선택지는 서버가 채우고 모델의 선택지·추천은 버린다", qs[0], { id: "c1", text: "알림이 울리나?", kind: "check", options: [{ label: "정상" }, { label: "이상" }] });
const answer = (value: unknown) => validateQuestionnaireAnswers(qs, { c1: value });
const okValue = (value: unknown) => {
  const r = answer(value);
  return r.ok ? r.answers.c1 : r.error;
};
eq("정상", okValue({ chosen: ["정상"] }), { chosen: ["정상"] });
eq("이상과 메모", okValue({ chosen: ["이상"], note: " 소리가 없다 " }), { chosen: ["이상"], note: "소리가 없다" });
eq("공백 메모는 뺀다", okValue({ chosen: ["이상"], note: "   " }), { chosen: ["이상"] });
eq("건너뜀", okValue({ skipped: true }), { skipped: true });
for (const [name, value] of [
  ["1001자 메모", { chosen: ["이상"], note: "가".repeat(1001) }],
  ["직접 입력", { custom: "됨" }],
  ["선택과 직접 입력", { chosen: ["정상"], custom: "됨" }],
  ["둘 다 고름", { chosen: ["정상", "이상"] }],
  ["모르는 label", { chosen: ["OK"] }],
  ["빈 답", {}],
] as const) eq(`${name} 거절`, answer(value).ok, false);

const answers = { c1: { chosen: ["이상"], note: "소리가 없다" } };
eq("답 글", buildQuestionnaireAnswerText(qs, answers), "브리프 질문지 답\n1. 알림이 울리나?: 이상 / 덧붙임: 소리가 없다");
eq("같은 답 재전송", questionnaireRetryVerdict({ id: "a", answers }, { id: "a", answers }), "same");
eq("결과를 바꾼 재전송", questionnaireRetryVerdict({ id: "a", answers }, { id: "a", answers: { c1: { chosen: ["정상"] } } }), "different");

setLocale("en");
const en = parse([{ id: "c1", text: "Does it ring?", kind: "check" }]);
eq("영어 선택지", en[0].options, [{ label: "OK" }, { label: "Problem" }]);
setLocale("ko");
eq("언어를 바꿔도 저장된 선택지로 검사한다", validateQuestionnaireAnswers(en, { c1: { chosen: ["Problem"] } }).ok, true);
setLocale("en");
const enParseFail = parseQuestionnaire("{");
eq("영어 파싱 실패 사유", enParseFail.ok ? null : enParseFail.error, "Could not read the questionnaire JSON");
const enAnswerFail = validateQuestionnaireAnswers(en, {});
eq("영어 답 실패 사유", enAnswerFail.ok ? null : enAnswerFail.error, "A question is missing an answer");
setLocale("ko");

const mixed = parse([
  { id: "s", text: "하나", kind: "single", options: [{ label: "A" }, { label: "B" }], recommended: "A" },
  { id: "m", text: "여럿", kind: "multi", options: [{ label: "A" }, { label: "B" }] },
  { id: "t", text: "글", kind: "text", recommended: "추천" },
]);
eq("기존 kind의 선택지·추천은 그대로", [mixed[0].recommended, mixed[1].options?.length, mixed[2].options, mixed[2].recommended], ["A", 2, undefined, "추천"]);
const kept = validateQuestionnaireAnswers(mixed, { s: { custom: "C" }, m: { chosen: ["A", "B"], custom: "D" }, t: { custom: "E" } });
eq("기존 kind의 직접 입력은 그대로", kept.ok, true);
eq("선택지 없는 single 거절", parseQuestionnaire(JSON.stringify({ questions: [{ id: "s", text: "q", kind: "single" }] })).ok, false);

for (const l of ["ko", "en"] as const) {
  setLocale(l);
  const nudge = CHECK_CARD_NUDGE();
  eq(`${l}: 시스템 안내에 붙는다`, buildCommonSystemAppend("/repo/alpha").includes(nudge), true);
  eq(`${l}: 두 줄, 400자 이하`, [nudge.split("\n").length, nudge.length <= 400], [2, true]);
  eq(`${l}: 예시가 그대로 읽힌다`, parseQuestionnaire(nudge.split("\n")[1]).ok, true);
}

console.log(`\nquestionnaire_check: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
