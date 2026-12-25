/**
 * 모든 대화 기록을 JSON 한 파일로 흘려 보낸다.
 * DB가 크므로 통째로 모으지 않고 세션마다, 순번 구간마다 읽어 쓴다.
 * 메타는 손으로 고른 칸만 적는다(재개 키·토큰·격리 설정이 새지 않게).
 * 사건은 화면에 보내는 중립 봉투 그대로다. 저장 때 가린 값은 가린 채로 나간다.
 */
import type { Response } from "express";
import { reportError } from "../observability/report";
import { lastSeqFromDisk, readEventsPage } from "./persistence";
import { sessionManager } from "./SessionManager";
import { toWireEvent } from "./wireEvent";

/** 한 번에 읽는 순번 구간의 크기. */
export const EXPORT_PAGE = 500;

export async function writeExport(res: Response): Promise<void> {
  // 격리(isolation) 세션은 목록에서 이미 빠진다. 손상 세션만 더 거른다.
  const sessions = sessionManager.list().filter((s) => s.status !== "corrupted");

  let wake: (() => void) | undefined;
  res.on("drain", () => wake?.());
  res.on("close", () => wake?.());
  /** 보낼 곳이 없어졌으면 false. */
  const write = async (chunk: string): Promise<boolean> => {
    if (res.destroyed) return false;
    if (!res.write(chunk)) await new Promise<void>((resolve) => (wake = resolve));
    return !res.destroyed;
  };

  const now = new Date().toISOString();
  res.set({
    "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename="aether-export-${now.slice(0, 10)}.json"`,
    "Cache-Control": "no-store",
  });
  if (!(await write(`{"formatVersion":1,"exportedAt":"${now}","sessions":[`))) return;

  for (const [i, s] of sessions.entries()) {
    let error: "unreadable" | undefined;
    let hiddenRanges: unknown[] = [];
    try {
      hiddenRanges = sessionManager.hiddenRangesOf(s.id);
    } catch (e) {
      error = "unreadable";
      void reportError(e, { component: "session", operation: "session.export.read", session_id: s.id });
    }
    const head = JSON.stringify({
      id: s.id,
      title: s.displayName,
      provider: s.provider,
      cwd: s.cwd,
      createdAt: s.createdAt,
      lastActivityAt: s.lastActivityAt,
      archivedAt: s.archivedAt,
      model: s.model || s.observedModel,
      ...(hiddenRanges.length ? { hiddenRanges } : {}),
    });
    if (!(await write(`${i ? "," : ""}${head.slice(0, -1)},"events":[`))) return;
    let first = true;
    try {
      const codec = sessionManager.codecOf(s.id);
      const last = lastSeqFromDisk(s.id);
      for (let from = 0; from <= last; from += EXPORT_PAGE) {
        const chunk: string[] = [];
        for (const ev of readEventsPage(s.id, from + EXPORT_PAGE, EXPORT_PAGE, from).events) {
          const wire = toWireEvent(ev, codec) as { kind: string; events?: unknown };
          // 중립 사건이 하나도 안 나온 원본은 빈 봉투라 뺀다.
          if (wire.kind !== "agent" || wire.events) chunk.push(JSON.stringify(wire));
        }
        if (chunk.length) {
          if (!(await write(`${first ? "" : ","}${chunk.join(",")}`))) return;
          first = false;
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (res.destroyed) return;
      }
    } catch (e) {
      error = "unreadable";
      void reportError(e, { component: "session", operation: "session.export.read", session_id: s.id });
    }
    if (!(await write(error ? `],"error":"${error}"}` : "]}"))) return;
  }
  res.end("]}");
}
