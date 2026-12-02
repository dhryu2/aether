/**
 * 글자 파일 첨부(texts): 사건에는 글과 texts가 따로 남고, 모델 입력에만 내용이 붙는다.
 * 데이터베이스는 실행마다 임시 SQLite 파일로 만든다. 끝나면 그 파일을 지운다.
 * 실제 모델은 부르지 않는다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Server } from "node:http";
import { isControlEvent } from "../types";
import { useTempDatabase, type TempDatabase } from "./support/tempDb";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.resolve(TEST_DIR, "..");
const LIVE_DATA = path.join(SERVER_DIR, "data");

if (!process.env.AETHER_DATA_DIR || path.resolve(process.env.AETHER_DATA_DIR) === path.resolve(LIVE_DATA)) {
  process.env.AETHER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "aether-texts-"));
}
process.env.AETHER_SKILLS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "aether-texts-skills-"));
delete process.env.AETHER_READ_CANON;

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, extra?: unknown) {
  const shown = cond || extra === undefined ? "" : ` — ${detail(extra)}`;
  console.log(`  ${cond ? "✅" : "❌"} ${name}${shown}`);
  cond ? pass++ : fail++;
}

function detail(err: unknown): string {
  const msg = err instanceof Error ? err.message : typeof err === "string" ? err : JSON.stringify(err);
  if (msg.includes("://") || msg.includes("@") || /postgres/i.test(msg)) return "연결 실패";
  return msg.slice(0, 400);
}

type Shot = { text: string };
type SendBody = { text: string; brief?: unknown; clientMessageId?: string; texts?: unknown };

async function main(): Promise<void> {
  const projectDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-texts-proj-")));
  process.env.AETHER_PROJECT_ROOT = projectDir;

  const { config } = await import("../config");
  if (path.resolve(config.dataDir) === path.resolve(LIVE_DATA)) throw new Error("데이터 폴더가 운영 data다");
  const store = await import("../sessions/persistence");
  const diary = await import("../db/sessionDiary");
  const { __resetEventLogsForTest } = await import("../sessions/eventLog");
  const { sessionManager } = await import("../sessions/SessionManager");
  const { sessionsRouter } = await import("../routes/sessions");
  const { streamRouter } = await import("../routes/stream");
  const { __registerProviderForTest } = await import("../providers/registry");
  const { mockEntry, MOCK_PROVIDER } = await import("./support/mockProvider");
  const { briefModelText } = await import("../agent-brief/rules");
  const { appendTexts, fenceFor } = await import("../sessions/textAttachments");
  const { parseTexts } = await import("../routes/sessions");
  const { setLocale } = await import("../i18n");
  const express = (await import("express")).default;

  const received: Shot[] = [];
  const unregister = __registerProviderForTest({
    ...mockEntry,
    createRuntime(opts) {
      const runtime = mockEntry.createRuntime(opts);
      runtime.push = (input) => {
        received.push({ text: input.text });
      };
      return runtime;
    },
  });

  const made = new Set<string>();
  const app = express();
  app.use(express.json());
  app.use("/api/sessions", streamRouter);
  app.use("/api/sessions", sessionsRouter);
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let tempDb: TempDatabase | undefined;

  function liveSession() {
    const session = sessionManager.create({ cwd: projectDir, provider: MOCK_PROVIDER, permissionMode: "full" });
    made.add(session.id);
    return session;
  }

  function userMsgs(sessionId: string) {
    return store.readEventsSince(sessionId, 0).filter((ev) => isControlEvent(ev, "user_msg"));
  }

  function briefEvents(sessionId: string) {
    return store.readEventsSince(sessionId, 0).filter((ev) => ev.kind === "brief_opened" || ev.kind === "brief_updated");
  }

  async function post(sessionId: string, body: SendBody): Promise<{ status: number; raw: string; json: Record<string, unknown> }> {
    const res = await fetch(`${base}/api/sessions/${sessionId}/message`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const raw = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      json = {};
    }
    return { status: res.status, raw, json };
  }

  async function readSse(sessionId: string): Promise<string> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 8000);
    const res = await fetch(`${base}/api/sessions/${sessionId}/stream?since=0`, { signal: abort.signal });
    const reader = res.body?.getReader();
    if (!reader) throw new Error("SSE 본문이 없다");
    const decoder = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        if (buf.includes("event: caught_up")) break;
      }
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
    return buf;
  }



  try {
    check(fenceFor("a") === "```" && fenceFor("x ```` y ` z") === "`````" && fenceFor("``") === "```", "울타리는 내용의 가장 긴 백틱보다 길다");
    check(appendTexts("글") === "글" && appendTexts("글", []) === "글", "첨부가 없으면 본문 그대로다");
    check(appendTexts("", [{ name: "a.csv", data: "1,2" }]) === "첨부: a.csv\n```\n1,2\n```", "본문이 비면 맨 앞 줄바꿈이 없다", appendTexts("", [{ name: "a.csv", data: "1,2" }]));
    check(
      appendTexts("본문", [{ name: "a.md", data: "```js\nx\n```" }, { name: "b", data: "z" }]) === "본문\n\n첨부: a.md\n````\n```js\nx\n```\n````\n\n첨부: b\n```\nz\n```",
      "여러 파일이 순서대로 붙고 안쪽 코드 울타리를 피한다",
    );
    setLocale("en");
    check(appendTexts("t", [{ name: "n.txt", data: "d" }]).includes("Attachment: n.txt"), "영어 로케일 접두");
    setLocale("ko");

    check(Array.isArray(parseTexts(undefined)) && (parseTexts(undefined) as unknown[]).length === 0, "texts가 없으면 빈 배열");
    check("error" in (parseTexts("x") as object), "배열이 아니면 거절");
    check("error" in (parseTexts(Array.from({ length: 21 }, () => ({ name: "a", data: "d" }))) as object), "21개는 거절");
    check("error" in (parseTexts([{ name: "a", data: "" }]) as object) && "error" in (parseTexts([{ name: "a" }]) as object), "빈 내용은 거절");
    check("error" in (parseTexts([{ name: "a", data: "x".repeat(256 * 1024 + 1) }]) as object), "256KB 넘으면 거절");
    const okTexts = parseTexts([{ name: "n".repeat(300), data: "x".repeat(256 * 1024) }, { data: "d" }]);
    check(Array.isArray(okTexts) && okTexts[0].name.length === 200 && okTexts[1].name === "attachment.txt", "이름은 200자로 자르고 없으면 기본 이름", Array.isArray(okTexts) ? okTexts.map((t) => t.name.length) : okTexts);

    tempDb = useTempDatabase("texts");
    await diary.openSessionDiary();

    const session = liveSession();
    const files = [{ name: "data.csv", data: "a,b\n1,2" }];
    let from = received.length;
    const sent = await post(session.id, { text: "봐 줘", texts: files, clientMessageId: "t-1" });
    const ev = userMsgs(session.id)[0] as { text?: string; texts?: unknown } | undefined;
    check(sent.status === 200, "texts 전송 200", sent.raw);
    check(ev?.text === "봐 줘" && JSON.stringify(ev.texts) === JSON.stringify(files), "사건에는 글과 texts가 따로 남는다", ev);
    check(received[from]?.text === appendTexts("봐 줘", files) && received[from].text.includes("a,b\n1,2"), "모델 입력에는 내용이 붙는다", received[from]?.text);
    const ondisk = store.readEventsSince(session.id, 0).find((e) => e.kind === "user_msg") as { texts?: unknown } | undefined;
    check(JSON.stringify(ondisk?.texts) === JSON.stringify(files), "디스크 기록에도 원문이 남는다", ondisk);

    from = received.length;
    const onlyFile = await post(session.id, { text: "", texts: files, clientMessageId: "t-2" });
    check(onlyFile.status === 200 && received[from]?.text.startsWith("첨부: data.csv"), "글 없이 파일만 보내도 된다", onlyFile.raw);

    from = received.length;
    await post(session.id, { text: "/brief 요청", texts: files, clientMessageId: "t-3" });
    check(received[from]?.text === appendTexts(briefModelText("요청"), files), "브리프 모델 글 뒤에도 붙는다", received[from]?.text?.slice(-60));

    const bad = await post(session.id, { text: "x", texts: [{ name: "a", data: "" }], clientMessageId: "t-4" });
    check(bad.status === 400, "잘못된 texts는 400", bad.raw);
    const empty = await post(session.id, { text: "", texts: [], clientMessageId: "t-5" });
    check(empty.status === 400, "글도 첨부도 없으면 400", empty.raw);
    const withQ = await post(session.id, { text: "", texts: files, questionnaire: { id: "q", answers: {} }, clientMessageId: "t-6" } as SendBody);
    check(withQ.status === 400, "질문지 답과 texts는 함께 못 보낸다", withQ.raw);
  } catch (err) {
    check(false, "texts 시험", err);
  } finally {
    try {
      setLocale("ko");
    } catch {
      /* 로케일 복구 */
    }
    for (const id of [...made]) {
      try {
        sessionManager.delete(id);
      } catch {
        /* 이미 없음 */
      }
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      setTimeout(resolve, 300);
    });
    try {
    } catch {
      /* 정리 */
    }
    __resetEventLogsForTest();
    diary.__resetSessionDiaryForTest();
    unregister();
    tempDb?.dispose();
    fs.rmSync(projectDir, { recursive: true, force: true });
    console.log(`\n${fail === 0 ? "✅" : "❌"} texts_attachment: ${pass} PASS / ${fail} FAIL`);
    process.exit(fail === 0 ? 0 : 1);
  }
}

void main();
