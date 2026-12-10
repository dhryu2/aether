/**
 * 보관 30일 뒤 자동 정리와 정리된 세션 목록 — 디스크 세션만, 모델 호출 0.
 * 임시 데이터 폴더와 임시 SQLite만 쓴다.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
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
  const [a, b, c, d] = [0, 1, 2, 3].map(() => crypto.randomUUID());
  const t0 = Date.now();
  const words: Record<string, string> = { [a]: "에이고유어", [b]: "비이고유어", [c]: "씨이고유어", [d]: "디이고유어" };
  const archivedAt: Record<string, number | undefined> = { [a]: t0 - 5 * DAY, [b]: t0 - 3 * DAY, [c]: undefined, [d]: t0 - 9 * DAY };
  // 폴더가 실제로 있어야 복원이 손상으로 보지 않는다
  const cwds: Record<string, string> = {};
  for (const id of [a, b, c, d]) cwds[id] = fs.mkdtempSync(path.join(os.tmpdir(), "aether-compact-cwd-"));
  for (const id of [a, b, c, d]) {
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

  check((await sessionManager.compactOneExpiredArchive(t0)) === null && fs.existsSync(folder(a)) && n("session_event", a) > 0, "30일이 안 지났으면 정리하지 않는다");

  const later = t0 + 30 * DAY + 1000;
  check((await sessionManager.compactOneExpiredArchive(later)) === a, "먼저 보관한 세션 하나만 정리한다");
  check(!fs.existsSync(folder(a)) && n("session_event", a) === 0, "정리하면 폴더와 사건 원본이 없어진다");
  check((await hit("에이고유어")) === 3, "정리한 세션도 검색에 걸린다");
  check(!sessionManager.list().some((s) => s.id === a) && fs.existsSync(folder(b)), "목록에서 빠지고 다른 세션은 그대로다");

  check((await sessionManager.compactOneExpiredArchive(later)) === b, "다음 호출은 다음 세션을 정리한다");
  check((await sessionManager.compactOneExpiredArchive(later)) === null, "그다음엔 정리할 것이 없다");
  check(fs.existsSync(folder(c)) && n("session_event", c) > 0, "보관하지 않은 세션은 남는다");
  check(fs.existsSync(folder(d)) && n("session_event", d) > 0, "외부 격리 세션은 정리하지 않는다");

  const list = (await (await fetch(`${base}/api/search/compacted-sessions`)).json()) as { sessions: { id: string; displayName: string | null; cwd: string | null; lastActivityAt: number }[] };
  const ids = list.sessions.map((s) => s.id);
  check(ids.length === 2 && ids.includes(a) && ids.includes(b), "정리된 세션 목록에 정리한 두 개만 나온다", ids);
  check(!ids.includes(c) && !ids.includes(d), "남아 있는 세션과 격리 세션은 목록에 없다");
  const ra = list.sessions.find((s) => s.id === a);
  check(ra?.displayName === "이름-에이고" && ra.cwd === cwds[a] && ra.lastActivityAt === 1003, "제목·폴더·마지막 활동이 맞다", ra);

  const r = await fetch(`${base}/api/sessions/${a}`, { method: "DELETE" });
  check(r.status === 200 && (await hit("에이고유어")) === 0 && n("session_letter_session", a) === 0, "인자 없는 삭제는 글자까지 지운다");
  const after = (await (await fetch(`${base}/api/search/compacted-sessions`)).json()) as { sessions: { id: string }[] };
  check(after.sessions.length === 1 && after.sessions[0].id === b, "삭제한 세션은 목록에서 빠진다");
  const bad = await fetch(`${base}/api/sessions/${b}?purge=0`, { method: "DELETE" });
  check(bad.status === 400 && (await hit("비이고유어")) === 3, "purge=0은 400이고 아무것도 지우지 않는다", bad.status);

  // ── 정리하면 안 되는 보관 세션 ──
  const [e, f, g] = [0, 1, 2].map(() => crypto.randomUUID());
  const { prepareIsolatedWorkspace } = await import("../sessions/isolatedWorkspace");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" });
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "aether-compact-repo-"));
  git(repo, "init", "-q");
  fs.writeFileSync(path.join(repo, "a.txt"), "x");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  const copy = prepareIsolatedWorkspace(repo, e, "work");
  fs.writeFileSync(path.join(copy.cwd, "b.txt"), "y");
  git(copy.cwd, "add", ".");
  git(copy.cwd, "commit", "-q", "-m", "작업"); // 커밋만 하고 반영하지 않은 작업
  const old = t0 - 9 * DAY;
  store.saveMeta({ id: e, cwd: copy.cwd, workspaceSource: copy.workspaceSource, createdAt: 1000, name: "copy", archivedAt: old } as never);
  store.saveMeta({ id: f, cwd: cwds[c], createdAt: 1000, name: "unarch", archivedAt: old } as never);
  store.saveMeta({ id: g, cwd: "", createdAt: 1000, name: "broken", archivedAt: old } as never);
  for (const id of [e, f]) await diary.appendDiaryDurable(id, um(1, `${id.slice(0, 4)}말`));
  sessionManager.restoreFromDisk();
  await rebuildSessionLetters();
  sessionManager.setArchived(f, false);
  check((await sessionManager.compactOneExpiredArchive(later)) === null, "복사본이 남은 세션·손상 세션·보관을 푼 세션은 정리하지 않는다");
  check(fs.existsSync(copy.cwd) && git(repo, "branch", "--list", "aether/*").toString().includes("aether/"), "커밋만 한 복사본과 그 브랜치가 그대로 남는다");
  check(fs.existsSync(folder(e)) && fs.existsSync(folder(f)), "세션 폴더도 그대로다");
} finally {
  server.close();
}
console.log(`\n${pass} 통과, ${fail} 실패`);
process.exit(fail ? 1 : 0);
