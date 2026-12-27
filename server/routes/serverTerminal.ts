/**
 * 서버 터미널 경로 — 서버 컴퓨터의 단일 OS 기본 셸을 열고 닫고 입출력을 잇는다.
 *
 * 보안: 원격 허용 스위치(`remoteTerminal`), 5분 비밀번호 재확인(`requireReauth`), 참여 기기 검증을
 * 세션 터미널 뷰와 동일하게 적용한다. 셸 경로·인자·시작 폴더는 요청으로 받지 않는다.
 */
import { Router, type Request, type Response } from "express";
import { isDirectLoopback } from "../auth/clientAddr";
import { reauthExpiresAt, requireReauth, requireRemoteAllowed } from "../auth/reauth";
import { config } from "../config";
import { st } from "../i18n";
import { reportResponseError } from "../observability/http";
import { invalidateAllProviderAuth } from "../providers/registry";
import { serverTerminal, ServerTerminalError, type ServerTerminalManager } from "../sessions/terminal/serverTerminal";
import { TERMINAL_LIMITS } from "../sessions/terminal/terminalRun";
import type { ServerTerminalStartResponse, ServerTerminalStatusResponse } from "../../shared/http";
import { attachTerminalIoRoutes, badTerminalRequest, failTerminal, inRange, notParticipant, validClient } from "./terminal";

function statusForError(code: ServerTerminalError["code"]): number {
  if (code === "unavailable") return 503;
  if (code === "launch_failed") return 502;
  return 409;
}

export function createServerTerminalRouter(manager: ServerTerminalManager = serverTerminal): Router {
  const router = Router();

  router.get("/status", (req: Request, res: Response) => {
    const body: ServerTerminalStatusResponse = {
      ...manager.info(),
      allowed: config.remoteTerminal || isDirectLoopback(req),
    };
    res.json(body);
  });

  router.post("/", requireRemoteAllowed("remoteTerminal"), requireReauth, async (req: Request, res: Response) => {
    const { clientId, cols, rows } = (req.body ?? {}) as Record<string, unknown>;
    if (!validClient(clientId) || !inRange(cols, TERMINAL_LIMITS.cols) || !inRange(rows, TERMINAL_LIMITS.rows)) {
      return badTerminalRequest(res);
    }
    try {
      const started = await manager.start({ clientId, cols, rows }, req.auth?.tokenId);
      const body: ServerTerminalStartResponse = {
        ok: true,
        ...(started.already ? { already: true } : {}),
        hostname: started.hostname,
        username: started.username,
        ...(started.startedAt !== undefined ? { startedAt: started.startedAt } : {}),
      };
      res.json(body);
    } catch (err) {
      if (err instanceof ServerTerminalError) return failTerminal(res, statusForError(err.code), err.code);
      void reportResponseError(res, err, { component: "routes", operation: "server_terminal.start" });
      return res.status(500).json({ error: st("routes.terminal.failed") });
    }
  });

  router.delete("/", requireRemoteAllowed("remoteTerminal"), async (req: Request, res: Response) => {
    const run = manager.currentRun();
    if (run && !run.allows(req.auth?.tokenId) && reauthExpiresAt(req.auth?.tokenId) === undefined) {
      if (notParticipant(req, res, run)) return;
    }
    try {
      await manager.stop("user");
      invalidateAllProviderAuth();
      res.json({ ok: true });
    } catch (err) {
      void reportResponseError(res, err, { component: "routes", operation: "server_terminal.stop" });
      return res.status(500).json({ error: st("routes.terminal.failed") });
    }
  });

  attachTerminalIoRoutes(router, {
    prefix: "",
    resolveRun: () => manager.currentRun(),
  });

  return router;
}

export const serverTerminalRouter = createServerTerminalRouter();
