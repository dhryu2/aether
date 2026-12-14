/**
 * 첨부(이미지·PDF) 영구 사본: 사건에는 ref만 남고, 파일은 세션 폴더 media/에 해시 이름으로 저장된다.
 * provider 입력에서는 base64로 되살아나고, 읽기 라우트는 이미지만 연다. 세션 삭제 때 폴더째 사라진다.
 * 데이터베이스는 실행마다 임시 SQLite 파일로 만든다. 실제 모델은 부르지 않는다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Server } from "node:http";
import { isControlEvent } from "../types";
import { useTempDatabase, type TempDatabase } from "./support/tempDb";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const LIVE_DATA = path.join(path.resolve(TEST_DIR, ".."), "data");

if (!process.env.AETHER_DATA_DIR || path.resolve(process.env.AETHER_DATA_DIR) === path.resolve(LIVE_DATA)) {
  process.env.AETHER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "aether-media-"));
}
process.env.AETHER_SKILLS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "aether-media-skills-"));
delete process.env.AETHER_READ_CANON;

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, extra?: unknown) {
  const shown = cond || extra === undefined ? "" : ` — ${typeof extra === "string" ? extra.slice(0, 300) : JSON.stringify(extra)?.slice(0, 300)}`;
  console.log(`  ${cond ? "✅" : "❌"} ${name}${shown}`);
  cond ? pass++ : fail++;
}

type Got = { images?: Array<{ media_type: string; data: string }>; documents?: Array<{ name: string; media_type: string; data: string }> };

async function main(): Promise<void> {
  const projectDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-media-proj-")));
  process.env.AETHER_PROJECT_ROOT = projectDir;

  const { config } = await import("../config");
  if (path.resolve(config.dataDir) === path.resolve(LIVE_DATA)) throw new Error("데이터 폴더가 운영 data다");
  const store = await import("../sessions/persistence");
  const diary = await import("../db/sessionDiary");
  const { __resetEventLogsForTest } = await import("../sessions/eventLog");
  const { sessionManager } = await import("../sessions/SessionManager");
  const { sessionsRouter } = await import("../routes/sessions");
  const { __registerProviderForTest } = await import("../providers/registry");
  const { mockEntry, MOCK_PROVIDER } = await import("./support/mockProvider");
  const { saveMedia, mediaDir } = await import("../sessions/sessionMedia");
  const express = (await import("express")).default;

  const received: Got[] = [];
  const unregister = __registerProviderForTest({
    ...mockEntry,
    createRuntime(opts) {
      const runtime = mockEntry.createRuntime(opts);
      runtime.push = (input) => {
        received.push({ images: input.images, documents: input.documents });
      };
      return runtime;
    },
  });

  const made = new Set<string>();
  const app = express();
  app.use(express.json({ limit: "50mb" }));
  app.use("/api/sessions", sessionsRouter);
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let tempDb: TempDatabase | undefined;

  const newSession = () => {
    const s = sessionManager.create({ cwd: projectDir, provider: MOCK_PROVIDER, permissionMode: "full" });
    made.add(s.id);
    return s;
  };
  const userMsgs = (id: string) => store.readEventsSince(id, 0).filter((ev) => isControlEvent(ev, "user_msg")) as Array<{ images?: Array<Record<string, string>>; documents?: Array<Record<string, string>> }>;
  const post = async (id: string, body: Record<string, unknown>) => {
    const res = await fetch(`${base}/api/sessions/${id}/message`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, raw: await res.text() };
  };
  const get = (id: string, ref: string) => fetch(`${base}/api/sessions/${id}/attachments/${ref}`);
  const REF_RE = /^[0-9a-f]{64}\.(png|jpg|gif|webp|pdf)$/;

  try {
    tempDb = useTempDatabase("media");
    await diary.openSessionDiary();

    const pngB64 = Buffer.from("fake-png-bytes-1").toString("base64");
    const pdfB64 = Buffer.from("%PDF-fake-bytes").toString("base64");
    const a = newSession();

    // 1. base64로 보내면 사건에는 ref만, 파일은 media/에, 모델에는 base64
    let from = received.length;
    const r1 = await post(a.id, { text: "사진", images: [{ media_type: "image/png", data: pngB64 }], documents: [{ name: "보고서.pdf", media_type: "application/pdf", data: pdfB64 }], clientMessageId: "m-1" });
    check(r1.status === 200, "base64 첨부 전송 200", r1.raw);
    const ev1 = userMsgs(a.id)[0];
    const img = ev1?.images?.[0];
    const doc = ev1?.documents?.[0];
    check(!!img && !("data" in img) && REF_RE.test(img.ref) && img.ref.endsWith(".png"), "사건의 이미지에는 data 없이 png ref만 있다", img);
    check(!!doc && !("data" in doc) && REF_RE.test(doc.ref) && doc.ref.endsWith(".pdf") && doc.name === "보고서.pdf", "사건의 PDF에는 ref와 name이 있다", doc);
    check(!!img && fs.readFileSync(path.join(config.dataDir, a.id, "media", img.ref)).toString("base64") === pngB64, "media/ 파일 바이트가 원본과 같다");
    check(received[from]?.images?.[0]?.data === pngB64 && received[from]?.documents?.[0]?.data === pdfB64 && received[from]?.documents?.[0]?.name === "보고서.pdf", "provider 입력에는 base64가 되살아난다", received[from]);

    // 2. 같은 내용은 한 파일
    await post(a.id, { text: "또", images: [{ media_type: "image/png", data: pngB64 }], clientMessageId: "m-2" });
    check(fs.readdirSync(mediaDir(a.id)).filter((f) => f.endsWith(".png")).length === 1, "같은 내용 두 번이어도 파일은 하나다");

    // 3. ref로 보내기
    from = received.length;
    const r3 = await post(a.id, { text: "ref", images: [{ media_type: "image/png", ref: img!.ref }], clientMessageId: "m-3" });
    check(r3.status === 200 && received[from]?.images?.[0]?.data === pngB64, "ref로 보내도 200이고 모델은 base64를 받는다", r3.raw);

    // 4. 잘못된 ref
    const b = newSession();
    const other = saveMedia(b.id, "image/png", Buffer.from("other-session").toString("base64"));
    const before = userMsgs(a.id).length;
    const bads: Array<[string, Record<string, unknown>]> = [
      ["다른 세션 ref", { media_type: "image/png", ref: other }],
      ["경로 탈출 ref", { media_type: "image/png", ref: "../x" }],
      ["대문자 해시", { media_type: "image/png", ref: img!.ref.toUpperCase() }],
      ["형식·확장자 불일치", { media_type: "image/jpeg", ref: img!.ref }],
    ];
    for (const [name, im] of bads) {
      const r = await post(a.id, { text: "x", images: [im], clientMessageId: `bad-${name}` });
      check(r.status === 400, `${name}는 400`, r);
    }
    check(userMsgs(a.id).length === before, "거절된 요청은 사건을 늘리지 않는다");

    // 5. 보관 세션은 409이고 media/가 생기지 않는다
    const c = newSession();
    sessionManager.setArchived(c.id, true);
    const r5 = await post(c.id, { text: "x", images: [{ media_type: "image/png", data: pngB64 }], clientMessageId: "m-5" });
    check(r5.status === 409 && !fs.existsSync(mediaDir(c.id)), "보관 세션은 409이고 media/가 없다", r5);

    // 6. 읽기 라우트
    const g = await get(a.id, img!.ref);
    const gb = Buffer.from(await g.arrayBuffer());
    check(g.status === 200 && g.headers.get("content-type")?.startsWith("image/png") === true, "GET 200 image/png", g.status);
    check(/immutable/.test(g.headers.get("cache-control") ?? "") && g.headers.get("x-content-type-options") === "nosniff", "캐시·nosniff 헤더");
    check(gb.toString("base64") === pngB64, "GET 바이트가 원본과 같다");
    check((await get(b.id, img!.ref)).status === 404, "다른 세션 id로는 404");
    check((await get("00000000-0000-4000-8000-000000000000", img!.ref)).status === 404, "없는 세션 id는 404");
    check((await get("..", img!.ref)).status === 404, "`..` 세션 id는 404");
    check((await get(a.id, doc!.ref)).status === 404, "pdf ref는 열지 않고 404");

    // 7. 삭제하면 폴더째 사라진다. 보관 30일 뒤 정리도 같은 delete(purge:false) 경로를 탄다.
    check(fs.existsSync(mediaDir(a.id)), "삭제 전에는 media/가 있다");
    sessionManager.delete(a.id, { purge: false });
    check(!fs.existsSync(path.join(config.dataDir, a.id)), "delete(purge:false) 뒤 세션 폴더가 없다");
    const d = newSession();
    await post(d.id, { text: "p", images: [{ media_type: "image/png", data: pngB64 }], clientMessageId: "m-7" });
    check(fs.existsSync(mediaDir(d.id)), "두 번째 세션에도 media/가 생긴다");
    sessionManager.delete(d.id, { purge: true });
    check(!fs.existsSync(path.join(config.dataDir, d.id)), "delete(purge:true) 뒤 세션 폴더가 없다");
  } catch (err) {
    check(false, "첨부 시험", err instanceof Error ? err.stack : String(err));
  } finally {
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
    __resetEventLogsForTest();
    diary.__resetSessionDiaryForTest();
    unregister();
    tempDb?.dispose();
    fs.rmSync(projectDir, { recursive: true, force: true });
    console.log(`\n${fail === 0 ? "✅" : "❌"} session_media: ${pass} PASS / ${fail} FAIL`);
    process.exit(fail === 0 ? 0 : 1);
  }
}

void main();
