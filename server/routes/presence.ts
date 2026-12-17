/**
 * 전역 주의 통로: GET /api/presence/stream
 *
 * 대화 통로와 다르다. 세션마다 더 열지 않고 하나다.
 * 처음 스냅샷, 이후 바뀐 방만. 대화 글자·도구 인자·카드 원문은 안 실는다.
 * 잠든 세션을 이 통로 때문에 깨우지 않는다.
 * 자동 재개 예약 문장(사람이 정한 짧은 문장)은 싣는다.
 */
import { Router, type Request, type Response } from "express";
import { config } from "../config";
import { registerLiveStream } from "../auth/liveStreams";
import { endIfRevoked } from "../middleware/auth";
import { sessionManager } from "../sessions/SessionManager";
import { AGENT_EVENT_CONTRACT_VERSION } from "../../shared/agentEvent";
import type { PresenceSnapshot } from "../../shared/http";

export const presenceRouter = Router();

const SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

function buildSnapshot(): PresenceSnapshot {
  const sessions = sessionManager.presenceSnapshot();
  // 웹 사이드바는 dm 방 id로도 찾는다.
  const channels = sessions.map((row) => ({ ...row, id: `dm:${row.id}` }));
  return { contractVersion: AGENT_EVENT_CONTRACT_VERSION, channels, sessions };
}

presenceRouter.get("/stream", (req: Request, res: Response) => {
  // 인증을 기다리는 사이 끊긴 연결은 close가 이미 지나가 정리가 불리지 않는다.
  if (req.destroyed) return;
  res.writeHead(200, SSE_HEADERS);
  res.flushHeaders?.();

  const MAX_PRESENCE_BACKLOG_BYTES = 2 * 1024 * 1024;
  let closed = false;
  let unsub: (() => void) | null = null;
  let hb: ReturnType<typeof setInterval> | null = null;
  // 로그인 토큰이 폐기되면 심장박동을 기다리지 않고 바로 닫는다.
  const unregister = registerLiveStream(req.auth?.tokenId, () => {
    cleanup();
    res.end();
  });

  function cleanup() {
    if (closed) return;
    closed = true;
    unregister();
    if (hb) {
      clearInterval(hb);
      hb = null;
    }
    if (unsub) {
      unsub();
      unsub = null;
    }
  }

  req.on("close", cleanup);
  res.on("error", cleanup);

  const write = (chunk: string) => {
    if (closed) return;
    try {
      if (!res.write(chunk) && (res.writableLength ?? 0) > MAX_PRESENCE_BACKLOG_BYTES) {
        cleanup();
        try { res.destroy?.(); } catch { /* 이미 닫힌 소켓 */ }
      }
    } catch {
      // 끊긴 클라이언트 연결은 구독만 정리한다.
      cleanup();
    }
  };

  write(`event: snapshot\ndata: ${JSON.stringify(buildSnapshot())}\n\n`);
  if (closed) return;

  unsub = sessionManager.subscribePresence((update) => {
    write(`data: ${JSON.stringify(update)}\n\n`);
  });

  hb = setInterval(() => {
    endIfRevoked(req, res, cleanup);
    if (closed) return;
    write("event: ping\ndata: {}\n\n");
  }, config.heartbeatMs);
});
