/**
 * 폴더 기반 프로젝트 API 및 프로젝트 목록(/api/project/list, /api/project/folder/*, /api/files/folder/*) 시험.
 * 모델 호출 0. 임시 데이터 폴더와 임시 Git 저장소만 쓴다.
 */
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-pfolder-data-")));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-pfolder-root-")));
const OUTSIDE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-pfolder-out-")));
process.env.AETHER_DATA_DIR = DATA;
process.env.AETHER_AUTH_MODE = "off"; // 셸에서 물려받은 password 모드면 고위험 경로가 재확인을 요구한다
process.env.AETHER_PROJECT_ROOT = ROOT;
process.env.AETHER_ALLOWED_ROOTS = ROOT;

const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("project_folder_routes");
const store = await import("../sessions/persistence");
const express = (await import("express")).default;
const { projectRouter } = await import("../routes/project");
const { filesRouter } = await import("../routes/files");

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 300)}`}`);
  cond ? pass++ : fail++;
}
function eq(name: string, actual: unknown, expected: unknown) {
  try {
    assert.deepStrictEqual(actual, expected);
    check(true, name);
  } catch {
    check(false, name, { actual, expected });
  }
}

function initGit(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "README.md"), "# alpha\n");
  fs.writeFileSync(path.join(dir, ".env"), "SECRET_TOKEN=topsecret\n");
  execFileSync("git", ["add", "README.md"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
}

function newSession(cwd: string, workspaceSource?: string): string {
  const id = randomUUID();
  fs.mkdirSync(path.join(DATA, id), { recursive: true });
  fs.writeFileSync(
    path.join(DATA, id, "meta.json"),
    JSON.stringify({ id, cwd, workspaceSource, provider: "claude", name: "세션", createdAt: Date.now() - 1000 }),
  );
  store.appendEvent(id, { seq: 1, ts: Date.now(), kind: "status", status: "completed" } as never);
  return id;
}

const repoA = path.join(ROOT, "alpha");
const repoACopy = path.join(ROOT, "alpha-copy");
const repoNoSess = path.join(ROOT, "standalone-app");
initGit(repoA);
initGit(repoACopy);
initGit(repoNoSess);
fs.writeFileSync(path.join(repoNoSess, "notes.txt"), "hello world\n");
fs.writeFileSync(path.join(repoNoSess, "package.json"), JSON.stringify({ scripts: { hello: "echo hi" } }));

newSession(repoA);
newSession(repoACopy, repoA);
sessionManager.restoreFromDisk();

const app = express();
app.use(express.json({ limit: "256kb" }));
app.use("/api/project", projectRouter);
app.use("/api/files", filesRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

async function req(urlPath: string, init?: RequestInit) {
  const r = await fetch(`${origin}${urlPath}`, {
    ...init,
    headers: { ...(init?.body ? { "content-type": "application/json" } : {}), ...(init?.headers ?? {}) },
  });
  return { status: r.status, json: (await r.json()) as any };
}

console.log("\n=== 프로젝트 목록과 고정 폴더 ===");
{
  const first = await req("/api/project/list");
  eq("초기 목록 200", first.status, 200);
  eq("세션 기반 원본 프로젝트 1개(복사본 중복 제거)", first.json.projects.length, 1);
  eq("원본 폴더 이름", first.json.projects[0].name, "alpha");
  eq("Git 브랜치 감지", first.json.projects[0].branch, "main");

  const denied = await req("/api/project/list", { method: "POST", body: JSON.stringify({ path: OUTSIDE }) });
  eq("허용 루트 밖 고정 거절 403", denied.status, 403);

  const pinned = await req("/api/project/list", { method: "POST", body: JSON.stringify({ path: repoNoSess }) });
  eq("세션 없는 폴더 고정 200", pinned.status, 200);
  eq("목록 2개로 증가", pinned.json.projects.length, 2);
  const stand = pinned.json.projects.find((p: any) => p.name === "standalone-app");
  check(!!stand && stand.pinned === true && stand.isGit === true && stand.changedCount >= 2, "고정 폴더 요약(Git·변경 수)", stand);
}

console.log("\n=== 세션 없는 폴더의 변경·스테이징·커밋·메모·명령 ===");
{
  const q = encodeURIComponent(repoNoSess);
  const ch = await req(`/api/project/folder/changes?path=${q}`);
  eq("folder changes 200", ch.status, 200);
  eq("projectName", ch.json.projectName, "standalone-app");
  check(ch.json.untracked.some((f: any) => f.path === "notes.txt"), "untracked 파일 표시");

  const stg = await req("/api/project/folder/git/stage", { method: "POST", body: JSON.stringify({ path: repoNoSess, paths: ["notes.txt"] }) });
  eq("folder stage 200", stg.status, 200);

  const diff = await req(`/api/project/folder/diff?path=${q}&file=notes.txt&staged=1`);
  eq("folder diff 200", diff.status, 200);
  eq("diff source git", diff.json.source, "git");

  const cmt = await req("/api/project/folder/git/commit", { method: "POST", body: JSON.stringify({ path: repoNoSess, message: "add notes" }) });
  eq("folder commit 200", cmt.status, 200);
  check(typeof cmt.json.commitHash === "string" && cmt.json.commitHash.length >= 7, "commitHash 반환");

  const putNotes = await req("/api/project/folder/notes", {
    method: "PUT",
    body: JSON.stringify({
      path: repoNoSess,
      markdown: "# 할 일 메모",
      todos: [
        { id: "t1", text: "첫 작업", done: false },
        { id: "t2", text: "완료 작업", done: true },
      ],
    }),
  });
  eq("folder notes PUT 200", putNotes.status, 200);
  const getNotes = await req(`/api/project/folder/notes?path=${q}`);
  eq("folder notes GET 왕복", [getNotes.json.markdown, getNotes.json.todos.length], ["# 할 일 메모", 2]);

  const listAfter = await req("/api/project/list");
  const stand = listAfter.json.projects.find((p: any) => p.name === "standalone-app");
  eq("목록에 미완료 할 일 수 1 반영", stand?.openTodoCount, 1);
  eq("목록에 hasNotes 반영", stand?.hasNotes, true);

  const cmds = await req(`/api/project/folder/commands?path=${q}`);
  eq("folder commands GET 200", cmds.status, 200);
  check(cmds.json.suggested.some((c: any) => c.command === "npm run hello"), "package.json 스크립트 감지");

  const runRes = await req("/api/project/folder/commands/run", {
    method: "POST",
    body: JSON.stringify({ path: repoNoSess, command: "echo folder-ok" }),
  });
  eq("folder commands run 200", runRes.status, 200);
  check(runRes.json.exitCode === 0 && String(runRes.json.output).includes("folder-ok"), "세션 없이 명령 실행 성공", runRes.json);
}

console.log("\n=== 실행 출력 스트림과 stream 실행 ===");
{
  // 원하는 글자가 올 때까지 SSE를 읽는다.
  const open = async (urlPath: string) => {
    const abort = new AbortController();
    const res = await fetch(`${origin}${urlPath}`, { signal: abort.signal });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let seen = "";
    return {
      res,
      async until(text: string) {
        while (!seen.includes(text)) {
          const { done, value } = await reader.read();
          if (done) break;
          seen += decoder.decode(value, { stream: true });
        }
        return seen.includes(text);
      },
      close: () => abort.abort(),
    };
  };
  const post = (url: string, body: object) => req(url, { method: "POST", body: JSON.stringify(body) });
  const sid = newSession(repoA);
  sessionManager.restoreFromDisk();
  const cases = [
    { label: "폴더", stream: `/api/project/folder/commands/stream?path=${encodeURIComponent(repoNoSess)}`, run: "/api/project/folder/commands/run", extra: { path: repoNoSess } },
    { label: "세션", stream: `/api/project/${sid}/commands/stream`, run: `/api/project/${sid}/commands/run`, extra: {} },
  ];
  for (const c of cases) {
    const es = await open(c.stream);
    eq(`${c.label} 스트림 SSE 머리글`, [es.res.status, es.res.headers.get("content-type")?.startsWith("text/event-stream")], [200, true]);
    check(await es.until("event: snapshot"), `${c.label} 첫 사건은 snapshot`);
    const started = await post(c.run, { ...c.extra, command: "echo live-ok; sleep 1", stream: true });
    check(started.status === 202 && started.json.command === "echo live-ok; sleep 1" && typeof started.json.startedAt === "number", `${c.label} stream 실행은 202`, started);
    eq(`${c.label} 중복 실행 409`, (await post(c.run, { ...c.extra, command: "echo x", stream: true })).status, 409);
    eq(`${c.label} 빈 명령 400`, (await post(c.run, { ...c.extra, command: " ", stream: true })).status, 400);
    check(await es.until("event: chunk"), `${c.label} 청크 수신`);
    check(await es.until("event: done"), `${c.label} done 수신`);
    es.close();
    const again = await open(c.stream);
    check(await again.until("live-ok"), `${c.label} 다시 붙으면 마지막 결과`);
    again.close();
  }
  eq("없는 세션 스트림 404", (await req(`/api/project/${randomUUID()}/commands/stream`)).status, 404);
  eq("허용 루트 밖 스트림 403", (await req(`/api/project/folder/commands/stream?path=${encodeURIComponent(OUTSIDE)}`)).status, 403);
}

console.log("\n=== 격리 작업 복사본 폴더는 원본과 메모 공유 ===");
{
  await req("/api/project/folder/notes", {
    method: "PUT",
    body: JSON.stringify({ path: repoA, markdown: "원본 메모", todos: [] }),
  });
  const copyNotes = await req(`/api/project/folder/notes?path=${encodeURIComponent(repoACopy)}`);
  eq("복사본 폴더 조회 시 원본 메모 공유", copyNotes.json.markdown, "원본 메모");
}

console.log("\n=== 폴더 기준 파일 탐색 및 보안 차단 ===");
{
  const q = encodeURIComponent(repoNoSess);
  const list = await req(`/api/files/folder?path=${q}`);
  eq("files/folder 200", list.status, 200);
  check(list.json.files.includes("notes.txt"), "일반 파일 포함");
  check(!list.json.files.includes(".env"), "비밀 파일 목록 제외");

  const tree = await req(`/api/files/folder/tree?path=${q}&dir=`);
  eq("files/folder/tree 200", tree.status, 200);
  check(tree.json.entries.some((e: any) => e.name === "notes.txt"), "트리에 notes.txt 포함");

  const content = await req(`/api/files/folder/content?path=${q}&file=notes.txt`);
  eq("files/folder/content 200", content.status, 200);
  eq("본문 일치", content.json.text, "hello world\n");

  const secret = await req(`/api/files/folder/content?path=${q}&file=.env`);
  eq("비밀 파일 가림", secret.json.redacted, true);

  const escape = await req(`/api/files/folder/content?path=${q}&file=../alpha/README.md`);
  eq("경로 탈출 400", escape.status, 400);

  const outside = await req(`/api/files/folder?path=${encodeURIComponent(OUTSIDE)}`);
  eq("허용 루트 밖 파일 조회 403", outside.status, 403);

  const unpin = await req(`/api/project/list?path=${q}`, { method: "DELETE" });
  eq("고정 해제 200", unpin.status, 200);
  eq("고정 해제 후 목록에서 제거", unpin.json.projects.some((p: any) => p.name === "standalone-app"), false);
}

server.close();
fs.rmSync(DATA, { recursive: true, force: true });
fs.rmSync(ROOT, { recursive: true, force: true });
fs.rmSync(OUTSIDE, { recursive: true, force: true });

console.log(`\n${pass} 통과, ${fail} 실패`);
if (fail) process.exit(1);
