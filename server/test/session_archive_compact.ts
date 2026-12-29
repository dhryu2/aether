/**
 * 이미 정리된 세션 목록 조회와 완전 삭제 — 디스크 세션만, 모델 호출 0.
 * 보관은 30일이 지나도 자동 정리하지 않고, 기존에 정리된 세션만 읽기 전용 조회·완전 삭제를 지원한다.
 * 임시 데이터 폴더와 임시 SQLite만 쓴다.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { useTempDatabase } from "./support/tempDb";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-archive-compact-"));
process.env.AETHER_DATA_DIR = dataDir;

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, extra?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || extra === undefined ? "" : ` — ${String(JSON.stringify(extra)).slice(0, 240)}`}`);
  cond ? pass++ : fail++;
}

const tmp = useTempDatabase("archive-compact");
const { openDatabaseAt } = await import("../db/sqlite");
const store = await import("../sessions/persistence");
const diary = await import("../db/sessionDiary");
const letter = await import("../db/sessionLetter");
const { rebuildSessionLetters } = await import("../search/rebuildLetter");
const { sessionManager } = await import("../sessions/SessionManager");
const { sessionsRouter } = await import("../routes/sessions");
const { searchRouter } = await import("../routes/search");
const express = (await import("express")).default;

const sql = (q: string, ...p: (string | number)[]) => openDatabaseAt(tmp.file).prepare(q).all(...p) as Record<string, unknown>[];
const n = (table: string, id: string) => Number(sql(`SELECT count(*) AS n FROM ${table} WHERE session_id = ?`, id)[0].n);
const um = (seq: number, text: string) => ({ seq, ts: 1000 + seq, kind: "user_msg", text }) as never;
const hit = async (word: string) => (await letter.searchSessionLetters({ query: word })).length;
const folder = (id: string) => path.join(dataDir, id);
const DAY = 24 * 3600_000;

const app = express();
app.use(express.json());
app.use("/api/sessions", sessionsRouter);
app.use("/api/search", searchRouter);
const server = app.listen(0);
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

try {
  await diary.openSessionDiary();
  await letter.openSessionLetter();
  const [a, b, c, d, oldArchived] = [0, 1, 2, 3, 4].map(() => crypto.randomUUID());
  const t0 = Date.now();
  const words: Record<string, string> = {
    [a]: "에이고유어",
    [b]: "비이고유어",
    [c]: "씨이고유어",
    [d]: "디이고유어",
    [oldArchived]: "오래된보관어",
  };
  const archivedAt: Record<string, number | undefined> = {
    [a]: t0 - 40 * DAY,
    [b]: t0 - 35 * DAY,
    [c]: undefined,
    [d]: t0 - 45 * DAY,
    [oldArchived]: t0 - 90 * DAY,
  };
  // 폴더가 실제로 있어야 복원이 손상으로 보지 않는다
  const cwds: Record<string, string> = {};
  for (const id of [a, b, c, d, oldArchived]) cwds[id] = fs.mkdtempSync(path.join(os.tmpdir(), "aether-compact-cwd-"));
  for (const id of [a, b, c, d, oldArchived]) {
    store.saveMeta({
      id,
      cwd: cwds[id],
      createdAt: 1000,
      name: `이름-${words[id].slice(0, 3)}`,
      ...(archivedAt[id] ? { archivedAt: archivedAt[id] } : {}),
      ...(id === d ? { isolation: { mcpServers: {} } } : {}),
    } as never);
    for (let s = 1; s <= 3; s++) await diary.appendDiaryDurable(id, um(s, `${words[id]} ${s}번째 말`));
  }
  sessionManager.restoreFromDisk();
  await rebuildSessionLetters();

  // 보관 자동 정리는 제거됐다 — 90일 지난 보관 세션도 원본과 폴더가 그대로 남는다.
  check(!("compactOneExpiredArchive" in sessionManager), "보관 자동 정리 메서드가 없다");
  check(
    fs.existsSync(folder(oldArchived)) && n("session_event", oldArchived) > 0 && sessionManager.list().some((s) => s.id === oldArchived && !!s.archivedAt),
    "30일 넘은 보관 세션도 원본·폴더·목록이 그대로 유지된다",
  );

  // 과거에 이미 정리된 세션(원본은 없고 검색 글자만 남은 상태)은 읽기 전용 목록 조회와 완전 삭제가 계속 동작한다.
  sessionManager.delete(a, { purge: false });
  sessionManager.delete(b, { purge: false });
  check(!fs.existsSync(folder(a)) && n("session_event", a) === 0 && (await hit("에이고유어")) === 3, "기존 정리된 세션은 검색 글자가 남는다");

  const list = (await (await fetch(`${base}/api/search/compacted-sessions`)).json()) as {
    sessions: { id: string; displayName: string | null; cwd: string | null; lastActivityAt: number }[];
  };
  const ids = list.sessions.map((s) => s.id);
  check(ids.length === 2 && ids.includes(a) && ids.includes(b), "정리된 세션 목록에 정리된 두 개만 나온다", ids);
  check(!ids.includes(c) && !ids.includes(d) && !ids.includes(oldArchived), "남아 있는 세션·보관 세션·격리 세션은 정리된 목록에 없다");
  const ra = list.sessions.find((s) => s.id === a);
  check(ra?.displayName === "이름-에이고" && ra.cwd === cwds[a] && ra.lastActivityAt === 1003, "제목·폴더·마지막 활동이 맞다", ra);

  const r = await fetch(`${base}/api/sessions/${a}`, { method: "DELETE" });
  check(r.status === 200 && (await hit("에이고유어")) === 0 && n("session_letter_session", a) === 0, "인자 없는 삭제는 글자까지 지운다");
  const after = (await (await fetch(`${base}/api/search/compacted-sessions`)).json()) as { sessions: { id: string }[] };
  check(after.sessions.length === 1 && after.sessions[0].id === b, "삭제한 세션은 목록에서 빠진다");
  const bad = await fetch(`${base}/api/sessions/${b}?purge=0`, { method: "DELETE" });
  check(bad.status === 400 && (await hit("비이고유어")) === 3, "purge=0은 400이고 아무것도 지우지 않는다", bad.status);
} finally {
  server.close();
}
console.log(`\n${pass} 통과, ${fail} 실패`);
process.exit(fail ? 1 : 0);
