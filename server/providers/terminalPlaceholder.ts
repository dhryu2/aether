import type { ProviderTerminal } from "./types";

/** 어댑터가 터미널 뷰를 구현하기 전의 자리표시. 호출하면 던진다. */
const notYet = async (): Promise<never> => {
  throw new Error("터미널 뷰가 아직 구현되지 않았다");
};
export const terminalNotImplemented: ProviderTerminal = { launch: notYet, history: notYet };
