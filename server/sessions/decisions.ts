/**
 * 사람이 직접 고른 결정 모으기 — 질문 카드의 답과 브리프 질문지의 답만 기록에서 뽑는다.
 * AI가 추측한 내용은 넣지 않는다. 모델도 git도 부르지 않는 순수 함수다.
 */
import type { SessionDecision } from "../../shared/brain";
import { pick } from "../i18n";
import { isControlEvent, type AetherEvent } from "../types";
import type { QuestionnaireAnswerValue, QuestionnaireQuestion } from "../../shared/http";
import type { ProviderEventCodec } from "./codec/types";
import { isHiddenSeq, type HiddenRange } from "./rewind";

export type { SessionDecision };

export const DECISIONS_MAX = 15;
export const DECISIONS_TEXT_MAX = 3_000;
const QUESTION_MAX = 300;
const ANSWER_MAX = 600;
/** 결정이 담긴 사건의 종류. 저장소에서 이것만 읽으면 된다. */
export const DECISION_EVENT_KINDS = ["question_request", "question_resolved", "questionnaire", "user_msg"] as const;

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** 카드로 답한 질문지의 답 한 칸. 건너뛰었으면 빈 글이다. */
function answerText(a: QuestionnaireAnswerValue | undefined): string {
  if (!a || a.skipped) return "";
  const body = [...(a.chosen ?? []), ...(a.custom ? [a.custom] : [])].join(", ");
  return body && a.note ? `${body} (${pick({ ko: "덧붙임", en: "Note" })}: ${a.note})` : body;
}

// buildQuestionnaireAnswerText가 만드는 글의 모양(머리말, 답 안 함, 추천 표시)을 두 언어 모두 읽는다.
const HEADING_RE = /^(?:브리프 질문지 답|Brief questionnaire answers)\s*\n/;
const NO_ANSWER_RE = /^(?:답 안 함|No answer)$/;
const RECOMMENDED_RE = / \((?:추천|recommended)\)(?= \/ (?:덧붙임|Note): |$)/;

/**
 * 「브리프 질문지 답」으로 시작하는 번호 목록을 질문과 답으로 나눈다. 카드 기록이 없는 글에만 쓴다.
 * 질문이 물음표로 끝나면 거기서, 아니면 첫 「: 」에서 자른다.
 */
function parseAnswerList(text: string): { question: string; answer: string }[] {
  if (!HEADING_RE.test(text)) return [];
  const items: string[] = [];
  for (const line of text.replace(HEADING_RE, "").split("\n")) {
    if (line.startsWith(`${items.length + 1}. `)) items.push(line.slice(`${items.length + 1}. `.length));
    else if (items.length) items[items.length - 1] += `\n${line}`; // 여러 줄로 쓴 답
  }
  return items.flatMap((item) => {
    const mark = item.indexOf("?: ");
    const at = mark >= 0 ? mark + 1 : item.indexOf(": ");
    if (at < 0) return [];
    const answer = oneLine(item.slice(at + 2)).replace(RECOMMENDED_RE, "");
    return answer && !NO_ANSWER_RE.test(answer) ? [{ question: item.slice(0, at), answer }] : [];
  });
}

/**
 * 세션 기록에서 사람이 내린 결정을 최신부터 모은다. 숨긴 구간은 빼고, 같은 질문은 가장 나중 답만 남긴다.
 * 최대 15건이고, 글로 폈을 때(formatDecisions) 3,000자를 넘지 않는 만큼만 돌려준다.
 */
export function extractSessionDecisions(events: readonly AetherEvent[], hiddenRanges: readonly HiddenRange[], codec: Pick<ProviderEventCodec, "normalize">): SessionDecision[] {
  const asked = new Map<string, string[]>();
  const sheets = new Map<string, QuestionnaireQuestion[]>();
  const latest = new Map<string, SessionDecision>();
  const add = (ev: AetherEvent, source: SessionDecision["source"], rawQuestion: string, rawAnswer: string) => {
    const question = oneLine(rawQuestion);
    const answer = oneLine(rawAnswer);
    if (!question || !answer) return;
    latest.delete(question); // 다시 넣어 순서를 마지막 답 기준으로 맞춘다
    latest.set(question, { seq: ev.seq, at: ev.ts, question: clip(question, QUESTION_MAX), answer: clip(answer, ANSWER_MAX), source });
  };
  for (const ev of events) {
    if (hiddenRanges.length && isHiddenSeq(ev.seq, hiddenRanges)) continue;
    if (isControlEvent(ev, "question_request")) {
      asked.set(ev.req.id, ev.req.questions.map((q) => q.question || q.header || ""));
    } else if (isControlEvent(ev, "question_resolved")) {
      if (ev.answered) asked.get(ev.id)?.forEach((q, i) => add(ev, "question_card", q, (ev.answers?.[i] ?? []).join(", ")));
    } else if (isControlEvent(ev, "questionnaire")) {
      if ("questions" in ev) sheets.set(ev.id, ev.questions);
    } else if (isControlEvent(ev, "user_msg") && !ev.sentBy) {
      const sheet = ev.questionnaireAnswer && sheets.get(ev.questionnaireAnswer.id);
      if (sheet) for (const q of sheet) add(ev, "brief", q.text, answerText(ev.questionnaireAnswer!.answers[q.id]));
      else for (const a of codec.normalize(ev)) if (a.type === "user_text") for (const d of parseAnswerList(a.text)) add(ev, "brief", d.question, d.answer);
    }
  }
  const out: SessionDecision[] = [];
  let size = 0;
  for (const d of [...latest.values()].reverse()) {
    size += formatDecisions([d]).length + 1;
    if (out.length >= DECISIONS_MAX || size > DECISIONS_TEXT_MAX) break;
    out.push(d);
  }
  return out;
}

/** 결정 목록을 인계서에 넣을 글로 편다. 줄마다 출처(어디서 답했는지, 기록 순번, 날짜)를 붙인다. */
export function formatDecisions(decisions: readonly SessionDecision[]): string {
  return decisions
    .map((d) => {
      const source = d.source === "brief" ? pick({ ko: "브리프 질문지", en: "brief questionnaire" }) : pick({ ko: "질문 카드", en: "question card" });
      return `- ${d.question} → ${d.answer} [${source} #${d.seq}, ${new Date(d.at).toLocaleDateString("sv")}]`;
    })
    .join("\n");
}
