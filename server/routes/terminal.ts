/**
 * 터미널 뷰 경로 — 세션을 터미널 화면으로 넘기고, 입력·크기·흐름 제어·출력 스트림을 잇는다.
 * provider를 모른다. 입출력 내용은 로그·오류 보고에 남기지 않는다.
 * 터미널 동안 대화 상태를 바꾸는 경로는 아래 가드가 막는다.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { registerLiveStream } from "../auth/liveStreams";
import { requireReauth, requireRemoteAllowed } from "../auth/reauth";
import { endIfRevoked } from "../middleware/auth";
import { reportResponseError } from "../observability/http";
import { sessionManager, TerminalBlockedError } from "../sessions/SessionManager";
import { TERMINAL_LIMITS } from "../sessions/terminal/terminalRun";
import { SSE_HEADERS } from "./stream";
import { st } from "../i18n";
import type { TerminalErrorCode } from "../../shared/http";

export const terminalRouter = Router();

export const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const HEARTBEAT_MS = 15_000;

export const inRange = (n: unknown, [lo, hi]: readonly number[]): n is number => typeof n === "number" && Number.isInteger(n) && n >= lo && n <= hi;
export const validClient = (v: unknown): v is string => typeof v === "string" && CLIENT_ID_RE.test(v);

export function failTerminal(res: Response, status: number, code: TerminalErrorCode, extra: object = {}) {
  return res.status(status).json({ error: st(`routes.terminal.${code}`), code, ...extra });
}
const fail = failTerminal;
/** 재확인으로 참여하지 않은 기기의 요청을 막는다. 막았으면 true. */
export function notParticipant(req: Request, res: Response, run: { allows(d: string | undefined): boolean }): boolean {
  if (run.allows(req.auth?.tokenId)) return false;
  fail(res, 403, "not_participant");
  return true;
}
export const badTerminalRequest = (res: Response) => res.status(400).json({ error: st("routes.terminal.badRequest") });
const badRequest = badTerminalRequest;

function blockedStatus(code: string): number {
  if (code === "unavailable") return 503;
  if (code === "history_unavailable" || code === "launch_failed") return 502;
  return 409;
}

/** 막힘 오류는 상태 코드로 바꾸고, 그 밖의 오류는 원인을 남기고 500으로 답한다. */
function replyFailure(res: Response, err: unknown, id: string, operation: string) {
  if (err instanceof TerminalBlockedError) return fail(res, blockedStatus(err.code), err.code as TerminalErrorCode);
  void reportResponseError(res, err, { component: "routes", operation, session_id: id });
  return res.status(500).json({ error: st("routes.terminal.failed") });
}

terminalRouter.post("/:id/terminal", requireRemoteAllowed("remoteTerminal"), requireReauth, async (req: Request, res: Response) => {
  const id = String(req.params.id);
  const { clientId, cols, rows } = (req.body ?? {}) as Record<string, unknown>;
  if (!validClient(clientId) || !inRange(cols, TERMINAL_LIMITS.cols) || !inRange(rows, TERMINAL_LIMITS.rows)) return badRequest(res);
  if (!sessionManager.isOpenable(id)) return res.status(404).json({ error: st("routes.common.sessionNotFound") });
  try {
    const r = await sessionManager.enterTerminal(id, { clientId, cols, rows });
    sessionManager.terminalRunOf(id)?.join(req.auth?.tokenId); // 재확인을 통과한 기기만 입력·크기·출력에 참여한다
    res.json({ ok: true, ...(r === "already" ? { already: true } : {}) });
  } catch (err) {
    replyFailure(res, err, id, "terminal.enter");
  }
});

terminalRouter.delete("/:id/terminal", async (req: Request, res: Response) => {
  const id = String(req.params.id);
  try {
    res.json(await sessionManager.exitTerminal(id));
  } catch (err) {
    replyFailure(res, err, id, "terminal.exit");
  }
});

type TerminalRunLike = NonNullable<ReturnType<typeof sessionManager.terminalRunOf>>;

/**
 * 실행 중인 터미널의 입력·크기 조절·수신 확인·출력 스트림 경로를 라우터에 붙인다.
 * 세션 터미널 뷰(`/:id/terminal`)와 서버 터미널(`/`)이 같은 검증과 보안 경계를 공유한다.
 */
export function attachTerminalIoRoutes(
  router: Router,
  opts: { prefix: string; resolveRun: (req: Request) => TerminalRunLike | undefined },
) {
  const { prefix, resolveRun } = opts;

  router.post(`${prefix}/input`, requireRemoteAllowed("remoteTerminal"), (req: Request, res: Response) => {
    const { clientId, seq, data, claim } = (req.body ?? {}) as Record<string, unknown>;
    if (!validClient(clientId) || typeof seq !== "number" || !Number.isInteger(seq) || seq < 1 || typeof data !== "string" || (claim !== undefined && typeof claim !== "boolean")) return badRequest(res);
    if (data.length > TERMINAL_LIMITS.inputMaxChars) return res.status(413).json({ error: st("routes.terminal.inputTooLarge") });
    const run = resolveRun(req);
    if (!run) return fail(res, 409, "terminal_inactive");
    if (notParticipant(req, res, run)) return;
    const r = run.input(clientId, seq, data, claim === true);
    if ("gap" in r) return fail(res, 409, "input_gap", { expected: r.gap });
    res.status(204).end();
  });

  router.post(`${prefix}/resize`, requireRemoteAllowed("remoteTerminal"), (req: Request, res: Response) => {
    const { clientId, cols, rows } = (req.body ?? {}) as Record<string, unknown>;
    if (!validClient(clientId) || !inRange(cols, TERMINAL_LIMITS.cols) || !inRange(rows, TERMINAL_LIMITS.rows)) return badRequest(res);
    const run = resolveRun(req);
    if (!run) return fail(res, 409, "terminal_inactive");
    if (notParticipant(req, res, run)) return;
    run.resize(clientId, cols, rows);
    res.status(204).end();
  });

  router.post(`${prefix}/ack`, (req: Request, res: Response) => {
    const { clientId, chars } = (req.body ?? {}) as Record<string, unknown>;
    if (!validClient(clientId) || typeof chars !== "number" || !Number.isInteger(chars) || chars < 0) return badRequest(res);
    const run = resolveRun(req);
    if (!run) return fail(res, 409, "terminal_inactive");
    if (notParticipant(req, res, run)) return;
    run.ack(clientId, chars);
    res.status(204).end();
  });

  router.get(`${prefix}/stream`, requireRemoteAllowed("remoteTerminal"), (req: Request, res: Response) => {
    if (req.destroyed) return;
    const clientId = req.query.clientId;
    if (!validClient(clientId)) return badRequest(res);
    const run = resolveRun(req);
    if (!run) return fail(res, 409, "terminal_inactive");
    if (notParticipant(req, res, run)) return;
    res.writeHead(200, SSE_HEADERS);
    res.flushHeaders?.();
    let closed = false;
    let detach = () => {};
    let hb: ReturnType<typeof setInterval> | undefined;
    // 로그인 토큰이 폐기되면 심장박동을 기다리지 않고 바로 닫는다.
    const unregister = registerLiveStream(req.auth?.tokenId, () => {
      cleanup();
      if (!res.writableEnded) res.end();
    });
    function cleanup() {
      if (closed) return;
      closed = true;
      unregister();
      if (hb) clearInterval(hb);
      hb = undefined;
      detach();
    }
    function safeWrite(chunk: string) {
      if (closed || res.writableEnded || res.destroyed) { cleanup(); return; }
      try {
        res.write(chunk);
      } catch {
        cleanup();
      }
    }
    req.on("close", cleanup);
    res.on("error", cleanup);
    try {
      detach = run.attach({
        clientId,
        send: (m) => safeWrite(`data: ${JSON.stringify(m)}\n\n`),
        close: () => {
          cleanup();
          if (!res.writableEnded) res.end();
        },
      });
    } catch {
      cleanup();
      if (!res.writableEnded) res.end();
      return;
    }
    if (!closed) {
      hb = setInterval(() => {
        endIfRevoked(req, res, cleanup); // 기기 자격이 취소되면 출력을 끊는다
        if (!closed) safeWrite(": hb\n\n");
      }, HEARTBEAT_MS);
    }
  });
}

attachTerminalIoRoutes(terminalRouter, {
  prefix: "/:id/terminal",
  resolveRun: (req) => sessionManager.terminalRunOf(String(req.params.id)),
});

/** 터미널 동안 대화 상태를 바꾸는 경로를 막는다. 슬롯이 없으면 그대로 지나간다. */
function terminalGuard(req: Request, res: Response, next: NextFunction) {
  if (sessionManager.terminalPhaseOf(String(req.params.id))) return fail(res, 409, "terminal_active");
  next();
}
terminalRouter.post(
  [
    "/:id/message", "/:id/wake", "/:id/rewind", "/:id/interrupt", "/:id/background-tasks/:taskId/stop",
    "/:id/model", "/:id/effort", "/:id/permissions", "/:id/commands", "/:id/permission", "/:id/question",
    "/:id/plan", "/:id/workspace/apply", "/:id/workspace/discard", "/:id/archive", "/:id/handoff", "/:id/auto-resume",
  ],
  terminalGuard,
);
terminalRouter.put("/:id/auto-resume", terminalGuard);
