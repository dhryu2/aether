/**
 * Codex 실행기 위에서 도는 세션(Codex·Ollama)의 터미널 뷰 — 대화형 화면을 띄울 명령과, 터미널 동안 쌓인 기록 읽기.
 *
 * 두 provider는 설정(공급처 `-c` 값, 설정 폴더)만 다르다. 그 차이는 호출하는 쪽이 `setup`으로 넘긴다.
 * 기록은 1회용 app-server에서 `thread/read`로 읽고, 어떤 경우에도 프로세스를 끝낸다.
 */
import type { PermissionMode } from "../../shared/http";
import { modelEnv } from "../providers/modelEnv";
import { resolveLaunch } from "../providers/installed";
import { TerminalCursorLostError, type ProviderTerminal, type TerminalHistory, type TerminalHistoryEvent, type TerminalLaunchOptions } from "../providers/types";
import { CLIENT_INFO, CodexAppServer, resolveCodexBin } from "./appServer";
import type { Thread } from "./protocol/v2/Thread";
import type { ThreadReadResponse } from "./protocol/v2/ThreadReadResponse";

export type CodexTerminalSetup = { configOverrides: readonly string[]; env: Record<string, string> };

// 화면(TUI)은 `approval_policy="untrusted"`를 받지 않고 꺼진다. 어떤 모드에도 넣지 않는다.
const ON_REQUEST = ["-a", "on-request", "-s", "workspace-write"];
// 승인 검토자는 대화 실행기처럼 항상 고정한다(사용자 설정 파일의 값이 새어 들지 않게).
const REVIEWER = (who: "user" | "auto_review") => ["-c", `approvals_reviewer="${who}"`];
/** 권한 모드 → TUI 인자. */
const MODE: Record<PermissionMode, string[]> = {
  manual: [...ON_REQUEST, ...REVIEWER("user")],
  edits: [...ON_REQUEST, ...REVIEWER("user")],
  auto: [...ON_REQUEST, ...REVIEWER("auto_review")],
  full: ["--dangerously-bypass-approvals-and-sandbox"],
};

/**
 * 화면을 띄울 인자. 남의 데몬을 건드리지 않도록 `--no-daemon`으로 띄우고, 자동 업데이트 확인을 끈다.
 * 시험용으로 따로 export.
 */
export function codexLaunchArgs(o: TerminalLaunchOptions, setup: CodexTerminalSetup): string[] {
  return [
    ...setup.configOverrides.flatMap((c) => ["-c", c]),
    "-c",
    "check_for_update_on_startup=false",
    ...(o.effort ? ["-c", `model_reasoning_effort="${o.effort}"`] : []),
    "resume",
    "--no-daemon",
    "--no-alt-screen", // 전체 화면 모드는 지나간 줄을 터미널에 남기지 않아 위로 스크롤할 수 없다
    ...MODE[o.permissionMode],
    o.resumeKey,
    ...(o.model ? ["-m", o.model] : []),
  ];
}

/**
 * `thread/read` 결과를 턴마다 가져올 사건으로 바꾼다. 저장 모양은 대화 중 저장되는 것과 같다:
 * 턴 시작·항목 완료·턴 완료 알림이고, 턴 완료 알림의 항목 목록은 비운다.
 * 커서는 마지막 턴 id이고, since가 기록에 없으면 TerminalCursorLostError다. 시험용으로 따로 export.
 */
export function codexHistoryFrom(thread: Thread, since?: string): TerminalHistory {
  const turns = thread.turns;
  const cursor = turns.at(-1)?.id ?? "";
  const from = !since ? 0 : turns.findIndex((t) => t.id === since) + 1;
  if (since && from === 0) throw new TerminalCursorLostError("터미널 진입 시점의 기록을 찾지 못했다");
  const events: TerminalHistoryEvent[] = [];
  const codex = (method: string, params: unknown): TerminalHistoryEvent => ({ kind: "codex", msg: { method, params } }) as TerminalHistoryEvent;
  for (const turn of turns.slice(from)) {
    // 항목 일부만 담긴 턴을 가져오면 조용히 빠지는 것이 생긴다. 일반 오류로 던져 실패 안내만 남긴다.
    if (turn.itemsView !== "full") throw new Error(`턴 항목이 전부 실려 오지 않았다(${turn.itemsView})`);
    const bare = { ...turn, items: [] };
    // 대화 중 저장 순서와 같게 사람 말이 턴 시작보다 앞선다.
    for (const item of turn.items) {
      if (item.type === "userMessage") events.push({ kind: "user_msg", text: item.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("") });
    }
    events.push(codex("turn/started", { threadId: thread.id, turn: { ...bare, status: "inProgress", error: null, completedAt: null, durationMs: null } }));
    for (const item of turn.items) {
      if (item.type === "userMessage") continue;
      events.push(codex("item/completed", { threadId: thread.id, turnId: turn.id, completedAtMs: (turn.completedAt ?? 0) * 1000, item }));
    }
    events.push(codex("turn/completed", { threadId: thread.id, turn: bare }));
  }
  return { events, cursor };
}

export function createCodexTerminal(setup: () => CodexTerminalSetup): ProviderTerminal {
  return {
    async launch(o) {
      const l = resolveLaunch(resolveCodexBin());
      return { file: l.command, args: [...l.args, ...codexLaunchArgs(o, setup())], env: modelEnv(setup().env) };
    },
    async history(o, since, timeoutMs) {
      const s = setup();
      const server = new CodexAppServer({
        configOverrides: s.configOverrides,
        env: modelEnv(s.env),
        onNotification: () => {},
        onServerRequest: async (r) => {
          throw new Error(`기록 읽기는 역방향 요청을 받지 않는다(${r.method})`);
        },
        onExit: () => {},
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const res = await Promise.race([
          (async () => {
            await server.initialize(CLIENT_INFO);
            return server.request<ThreadReadResponse>("thread/read", { threadId: o.resumeKey, includeTurns: true }, timeoutMs);
          })(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("기록 읽기 시간 초과")), timeoutMs);
          }),
        ]);
        return codexHistoryFrom(res.thread, since);
      } finally {
        clearTimeout(timer);
        await server.close().catch(() => {});
      }
    },
  };
}
