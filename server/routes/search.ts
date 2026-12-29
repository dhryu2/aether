import { reportResponseError } from "../observability/http";
import { reportError } from "../observability/report";
/**
 * 과거이력 검색 라우트.
 *   GET /api/search?q=<검색어>&sessionId=<id>&limit=<n>&sort=newest|oldest
 *   + fromTs·toTs (선택)
 *   GET /api/search/session/:id?after=<id> 또는 ?before=<id>  — 지운 세션의 대화 글(검색 색인, 읽기 전용)
 * 인증 게이트 뒤(보호). 검색 비활성(config.search=false)이면 index.ts에서 미등록.
 * 세션 글자 색인만 읽는다. 검색 파일은 열지 않는다.
 */
import { Router, type Request, type Response } from "express";
import { st } from "../i18n";
import { getLetterSessionPage, listLetterSessions, searchSessionLetters, searchSessionTitles, sessionLetterReady, type LetterSearchHit } from "../db/sessionLetter";
import { recordSearchAudit } from "../db/searchAudit";
import { readSearchSummarize, writeSearchSummarize } from "../search/summarySetting";
import { sessionManager } from "../sessions/SessionManager";

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 지운 세션도 색인에는 남는다. 화면이 열 수 없는 결과를 알아보게 표시한다. */
function sessionExists(id: string): boolean {
  return !!sessionManager.get(id) || sessionManager.hasDiskSession(id);
}

export const searchRouter = Router();

function optStr(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function optFinite(v: unknown): number | undefined {
  if (typeof v !== "string" && typeof v !== "number") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

// 검색 결과 요약 스위치. 저장값이 config보다 우선하고, 다음 검색부터 적용된다.
searchRouter.get("/summary-setting", (_req: Request, res: Response) => {
  res.json({ enabled: readSearchSummarize() });
});

searchRouter.put("/summary-setting", (req: Request, res: Response) => {
  const { enabled } = (req.body ?? {}) as { enabled?: unknown };
  if (typeof enabled !== "boolean") return res.status(400).json({ error: st("routes.search.summarySettingInvalid") });
  res.json({ enabled: writeSearchSummarize(enabled) });
});

function decorateHit(h: LetterSearchHit, matchedTitle?: boolean) {
  const exists = sessionExists(h.sessionId);
  return {
    ...h,
    ...(exists ? {} : { deleted: true }),
    ...(exists && sessionManager.isArchived(h.sessionId) ? { archived: true } : {}),
    ...(matchedTitle ? { matchedTitle: true } : {}),
  };
}

searchRouter.get("/", async (req: Request, res: Response) => {
  const q = typeof req.query.q === "string" ? req.query.q : "";
  if (!q.trim()) return res.json({ results: [], hasMore: false, nextOffset: 0 });
  const sessionId = optStr(req.query.sessionId);
  const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 50);
  const rawOffset = optFinite(req.query.offset);
  const offset = rawOffset !== undefined && rawOffset > 0 ? Math.trunc(rawOffset) : 0;
  const sort = req.query.sort === "newest" || req.query.sort === "oldest" ? req.query.sort : undefined;
  const roleRaw = optStr(req.query.role);
  const role = roleRaw === "user" || roleRaw === "assistant" || roleRaw === "tool" ? roleRaw : undefined;
  const chatOnly = role === "tool" ? false : req.query.chatOnly === "1" || req.query.chatOnly === "true";
  const projectCwd = optStr(req.query.projectCwd);
  const statusRaw = optStr(req.query.status);
  const status = statusRaw === "active" || statusRaw === "archived" || statusRaw === "deleted" ? statusRaw : undefined;
  const includeTitle = req.query.includeTitle !== "0" && req.query.includeTitle !== "false" && !sessionId && role !== "tool";
  const fromTs = optFinite(req.query.fromTs);
  const toTs = optFinite(req.query.toTs);
  const filters = {
    ...(sessionId ? { sessionId } : {}),
    ...(fromTs !== undefined ? { fromTs } : {}),
    ...(toTs !== undefined ? { toTs } : {}),
    ...(chatOnly ? { chatOnly: true } : {}),
    ...(role ? { role } : {}),
    ...(projectCwd ? { projectCwd } : {}),
    ...(status ? { status } : {}),
    ...(sort ? { sort } : {}),
    ...(offset > 0 ? { offset } : {}),
  };
  try {
    if (!sessionLetterReady()) throw new Error("세션 글자 색인을 열지 못했다");
    const knownSessions = sessionManager.list();
    let includeSessionIds: string[] | undefined;
    let excludeSessionIds: string[] | undefined;
    if (status === "active") includeSessionIds = knownSessions.filter((s) => !s.archivedAt).map((s) => s.id);
    else if (status === "archived") includeSessionIds = knownSessions.filter((s) => !!s.archivedAt).map((s) => s.id);
    else if (status === "deleted") excludeSessionIds = knownSessions.map((s) => s.id);

    const rawBodyHits = await searchSessionLetters({
      query: q,
      sessionId,
      limit: limit + 1,
      offset,
      sort,
      chatOnly,
      role,
      projectCwd,
      fromTs,
      toTs,
      includeSessionIds,
      excludeSessionIds,
    });
    const visibleBody = rawBodyHits.filter((h) => !sessionManager.isExternal(h.sessionId));
    const hasMore = visibleBody.length > limit;
    const pageBody = visibleBody.slice(0, limit);

    let titleHits: LetterSearchHit[] = [];
    const titleMatchedIds = new Set<string>();
    if (includeTitle) {
      titleHits = (
        await searchSessionTitles({
          query: q,
          limit: 20,
          sort,
          projectCwd,
          fromTs,
          toTs,
          includeSessionIds,
          excludeSessionIds,
        })
      ).filter((h) => !sessionManager.isExternal(h.sessionId));
      for (const h of titleHits) titleMatchedIds.add(h.sessionId);
    }

    const bodySessionIds = new Set(pageBody.map((h) => h.sessionId));
    const titleOnly = offset === 0 ? titleHits.filter((h) => !bodySessionIds.has(h.sessionId)).slice(0, 10) : [];
    const results = [
      ...titleOnly.map((h) => decorateHit(h, true)),
      ...pageBody.map((h) => decorateHit(h, titleMatchedIds.has(h.sessionId))),
    ];
    const nextOffset = offset + pageBody.length;
    try {
      await recordSearchAudit({
        actorId: "person",
        query: q,
        filters,
        hits: results.map((h) => ({ sessionId: h.sessionId, seq: h.seq, part: h.part })),
      });
    } catch (err) {
      void reportError(err, { component: "routes", operation: "search.audit.append" }); console.error("[aether] 검색 감사 실패:", err);
    }
    res.json({ results, hasMore, nextOffset });
  } catch (err) {
    void reportResponseError(res, err, { component: "routes", operation: "search.query.run" }); console.error("[aether] 검색 실패:", err);
    res.status(500).json({ error: st("routes.search.failed") });
  }
});

// 원본은 정리됐고 검색 글자만 남은 세션 목록. 화면이 「보관됨」 안에 읽기 전용으로 보인다.
searchRouter.get("/compacted-sessions", async (_req: Request, res: Response) => {
  try {
    if (!sessionLetterReady()) throw new Error("세션 글자 색인을 열지 못했다");
    const sessions = (await listLetterSessions())
      .filter((r) => !sessionExists(r.sessionId) && !sessionManager.isExternal(r.sessionId))
      .map((r) => ({ id: r.sessionId, displayName: r.displayName, cwd: r.cwd, model: r.model, createdAt: r.createdAt, lastActivityAt: r.lastTs ?? r.createdAt ?? 0 }))
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    res.json({ sessions });
  } catch (err) {
    void reportResponseError(res, err, { component: "routes", operation: "search.compacted.list" }); console.error("[aether] 정리된 세션 목록 실패:", err);
    res.status(500).json({ error: st("routes.search.failed") });
  }
});

searchRouter.get("/session/:id", async (req: Request, res: Response) => {
  const id = String(req.params.id ?? "");
  if (!SESSION_ID_RE.test(id)) return res.status(400).json({ error: st("routes.search.failed") });
  const after = optFinite(req.query.after) ?? 0;
  const before = optFinite(req.query.before);
  const rawLimit = optFinite(req.query.limit);
  const limit = rawLimit !== undefined ? Math.min(Math.max(Math.trunc(rawLimit), 10), 100) : 100;
  if (req.query.before !== undefined && (req.query.after !== undefined || before === undefined || !Number.isSafeInteger(before) || before <= 0)) {
    return res.status(400).json({ error: st("routes.search.failed") });
  }
  if (sessionManager.isExternal(id)) return res.json({ rows: [] });
  try {
    if (!sessionLetterReady()) throw new Error("세션 글자 색인을 열지 못했다");
    const rows = await getLetterSessionPage(id, after, limit, undefined, before);
    res.json({ rows });
  } catch (err) {
    void reportResponseError(res, err, { component: "routes", operation: "search.deleted_session.read" }); console.error("[aether] 지운 세션 글 읽기 실패:", err instanceof Error ? err.message : "unknown");
    res.status(500).json({ error: st("routes.search.failed") });
  }
});
