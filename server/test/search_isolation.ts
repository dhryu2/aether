/**
 * 외부 격리 세션이 검색 색인에 들어가지 않는지, 이미 남은 글자도 session_search 결과에 나오지 않는지 — 모델 호출 0.
 * 임시 데이터 폴더와 임시 SQLite만 쓴다. 표지 글자는 더미 값이다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-search-isolation-")));
const ROOT = path.join(tmp, "root");
fs.mkdirSync(ROOT, { recursive: true });
process.env.AETHER_DATA_DIR = path.join(tmp, "data");
process.env.AETHER_PROJECT_ROOT = ROOT;

const { useTempDatabase } = await import("./support/tempDb");
const { __registerProviderForTest, codecFor } = await import("../providers/registry");
const realCodec = codecFor("claude"); // 색인 추출은 실제 해석기로 본다
const mock = await import("./support/mockProvider");
const { sessionManager } = await import("../sessions/SessionManager");
const diary = await import("../db/sessionDiary");
const letter = await import("../db/sessionLetter");
const { rebuildSessionLetters } = await import("../search/rebuildLetter");
const { searchToolDef } = await import("../search/agentTool");

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, extra?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || extra === undefined ? "" : ` — ${String(JSON.stringify(extra)).slice(0, 240)}`}`);
  cond ? pass++ : fail++;
}

const unregister = __registerProviderForTest({
  ...mock.mockEntry,
  id: "claude",
  codec: realCodec,
  services: { ...mock.mockServices, provider: "claude", displayName: "Fake", isolatedSession: true, availability: async () => ({ available: true }) },
} as never);

const WORD = "DUMMYISOWORD";
const um = (seq: number, text: string) => ({ seq, ts: 1000 + seq, kind: "user_msg", text }) as never;
const hits = async (id: string) => (await letter.searchSessionLetters({ query: WORD, sessionId: id })).length;

try {
  useTempDatabase("search-isolation");
  await diary.openSessionDiary();
  await letter.openSessionLetter();

  const iso = sessionManager.create({ provider: "claude", cwd: ROOT, isolation: { mcpServers: { acme: "http://127.0.0.1:9000/mcp?ctx=a" } } });
  const plain = sessionManager.create({ provider: "claude", cwd: ROOT });
  for (const id of [iso.id, plain.id]) await diary.appendDiaryDurable(id, um(1, `${WORD} hello`));

  console.log("\n=== 부팅 재생성 ===");
  await rebuildSessionLetters();
  check((await hits(plain.id)) === 1, "보통 세션은 색인에 들어간다");
  check((await hits(iso.id)) === 0, "격리 세션은 재생성이 색인에 넣지 않는다");

  console.log("\n=== 이미 색인에 남은 격리 세션 ===");
  // 재생성은 격리 세션을 건너뛰기만 하지 않고 남은 글자를 지운다.
  const leftover = (id: string) => letter.replaceSessionLetter(id, [{ seq: 1, part: 0, role: "user", ts: 1001, content: `${WORD} leftover` }], [], {
    displayName: null, cwd: ROOT, model: null, createdAt: 1, lineageId: id,
  });
  await leftover(iso.id);
  await rebuildSessionLetters();
  check((await hits(iso.id)) === 0, "재생성이 격리 세션의 남은 글자를 지운다");

  await letter.replaceSessionLetter(iso.id, [{ seq: 1, part: 0, role: "user", ts: 1001, content: `${WORD} leftover` }], [], {
    displayName: null, cwd: ROOT, model: null, createdAt: 1, lineageId: iso.id,
  });
  check((await hits(iso.id)) === 1, "(준비) 옛 색인에 격리 세션 글자가 남아 있다");
  const tool = searchToolDef();
  const text = async (args: Record<string, unknown>) =>
    (await tool.handler(args, { cwd: ROOT, services: {} as never, sessionId: "runner" })).content.map((p) => p.text).join("\n");
  const found = await text({ query: WORD });
  check(found.includes(plain.id.slice(0, 8)) || found.includes(plain.id), "session_search는 보통 세션을 보여 준다", found.slice(0, 200));
  check(!found.includes(iso.id), "session_search 검색 결과에 격리 세션이 없다", found.slice(0, 200));
  check(!(await text({ session_id: iso.id })).includes("leftover"), "원문 탐색으로도 격리 세션을 읽을 수 없다");
  check(!(await text({ session_id: iso.id, around_id: 1 })).includes("leftover"), "스크롤로도 격리 세션을 읽을 수 없다");

  console.log("\n=== 격리 세션 삭제 ===");
  await leftover(iso.id);
  sessionManager.delete(iso.id);
  check((await hits(iso.id)) === 0 && !(await letter.hasLetterSession(iso.id)), "격리 세션을 지우면 검색 글자도 지워진다");
} finally {
  unregister();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\nsearch_isolation: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
