/** 글자 파일 첨부(texts)를 모델 입력 글로 붙인다. provider와 무관하게 공통 계층에서 한 번만 만든다. */
import { st } from "../i18n";
import type { TextAttachment } from "../types";

/** 안의 가장 긴 백틱 연속보다 한 개 길게(최소 3개). 내용이 울타리를 닫지 못하게 한다. */
export function fenceFor(data: string): string {
  const longest = Math.max(0, ...(data.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

/** 본문 뒤에 각 파일을 `첨부: 이름` + 코드 울타리로 붙인 글. 파일이 없으면 본문 그대로다. */
export function appendTexts(text: string, texts?: TextAttachment[]): string {
  if (!texts?.length) return text;
  return texts.reduce((acc, t) => {
    const fence = fenceFor(t.data);
    return `${acc}${acc ? "\n\n" : ""}${st("routes.sessions.textAttachmentHeader", { name: t.name })}\n${fence}\n${t.data}\n${fence}`;
  }, text);
}
