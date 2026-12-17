import { classifyError, isExpectedError } from '../observability/event';
import { reportError } from "../observability/report";
/**
 * Phase 2 하드닝 미들웨어 팩토리 모음. index.ts를 깔끔히 유지하기 위해 분리.
 * 모두 config 플래그로 게이트되며, 켜고 끄는 책임은 index.ts가 진다.
 */
import compression from "compression";
import type { ErrorRequestHandler, RequestHandler } from "express";
import net from "node:net";
import { config } from "../config";
import { st } from "../i18n";

/**
 * 압축 — SSE는 절대 압축 금지(끝나지 않는 스트림이 압축 버퍼에 갇혀 '얼어붙음').
 * filter로 text/event-stream을 제외. stream.ts의 `no-transform`이 2차 방어.
 */
export function sseSafeCompression(): RequestHandler {
  return compression({
    filter: (req, res) => {
      const ct = String(res.getHeader("Content-Type") || "");
      if (ct.includes("text/event-stream")) return false; // SSE 비압축
      return compression.filter(req, res);
    },
  });
}

/**
 * 중앙 에러 핸들러(4-arg) — 반드시 모든 라우터 뒤, 맨 끝에 mount.
 * SSE 스트리밍 도중 throw면 헤더가 이미 나갔으므로 기본 핸들러에 위임(스트림만 종료).
 * Express 5는 async rejection을 자동 next(err)로 넘긴다.
 */
export const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  // 본문 파서가 명시한 입력 거절만 정상 사용자 행동이다. 임의의 4xx 예외는 수집한다.
  // 라우터의 경로 해석 거절(잘못된 % 인코딩)도 입력 거절이다.
  const parserRejected = !!err && typeof err === 'object' && (['entity.parse.failed', 'entity.too.large', 'encoding.unsupported', 'charset.unsupported', 'request.aborted', 'parameters.too.many'].includes(err.type) || (err instanceof URIError && (err as { status?: unknown }).status === 400));
  if (parserRejected) {
    classifyError(err, 'user_action');
  }
  void reportError(err, { component: "api", operation: "request.handle" });
  if (isExpectedError(err) && !res.headersSent) {
    res.locals.errorOrigin = err?.errorOrigin === 'external_environment' ? 'external_environment' : 'user_action';
    res.setHeader('X-Aether-Error-Origin', res.locals.errorOrigin);
  }
  if (res.headersSent) return next(err); // SSE 도중 → 기본 핸들러(연결 종료)
  const e = err as { status?: number; statusCode?: number; message?: string };
  const status = e.status ?? e.statusCode ?? 500;
  // 오류 객체를 통째로 찍으면 파서 오류의 body 속성에 요청 본문(비밀번호 등)이 실려 로그에 남는다.
  if (!parserRejected) console.error("[aether] error:", err instanceof Error ? (err.stack ?? err.message) : String(err));
  res.status(status).json({ error: status >= 500 ? st("routes.common.internalError") : String(e.message ?? err) });
};

/** Host 헤더에서 포트를 뗀 이름. 대괄호 IPv6도 처리한다. */
function hostName(host: string): string {
  const m = /^\[([^\]]*)\](?::\d*)?$/.exec(host);
  return (m ? m[1] : host.replace(/:\d*$/, "")).toLowerCase();
}

/** 이 서버가 정상으로 받는 이름: IP, localhost, 점 없는 이름(MagicDNS 짧은 이름), *.ts.net. */
function allowedHostName(name: string): boolean {
  return net.isIP(name) !== 0 || name === "localhost" || (name !== "" && !name.includes(".")) || name.endsWith(".ts.net");
}

/**
 * 브라우저가 보낸 요청 검사.
 * - checkHost: Host 이름을 허용 목록(기본 규칙 + extraHosts)으로 거른다(DNS 재바인딩 방어). 포트는 보지 않는다.
 * - 상태를 바꾸는 메서드는 같은 출처에서 온 것만 받는다. Origin과 Sec-Fetch-Site가 모두 없는
 *   비브라우저 요청(관리 앱, curl, 시험)은 통과한다. 브라우저는 교차 출처 요청에 Origin을 늘 붙인다.
 */
export function browserRequestGuard(opts: { checkHost: boolean; extraHosts?: string[] }): RequestHandler {
  return (req, res, next) => {
    const host = req.get("host") ?? "";
    const name = hostName(host);
    if (opts.checkHost && !allowedHostName(name) && !opts.extraHosts?.includes(name)) {
      res.status(403).json({ error: "forbidden_host" });
      return;
    }
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    const origin = req.get("origin");
    let same: boolean;
    if (origin !== undefined) {
      try {
        // 앞단이 Host를 바꿔 넘길 수 있어 원래 Host와 넘겨받은 호스트(req.host)를 둘 다 받는다.
        const u = new URL(origin);
        const o = u.host.toLowerCase();
        // 스킴: http/https만, 앞단이 HTTPS로 종단한 요청(req.secure)은 https 출처만 같은 출처로 본다.
        const schemeOk = (u.protocol === "http:" || u.protocol === "https:") && (!req.secure || u.protocol === "https:");
        same = schemeOk && (o === host.toLowerCase() || o === req.host?.toLowerCase());
      } catch {
        same = false;
      }
    } else {
      const site = req.get("sec-fetch-site");
      same = site === undefined || site === "same-origin" || site === "none";
    }
    if (!same) {
      res.status(403).json({ error: "forbidden_origin" });
      return;
    }
    next();
  };
}
