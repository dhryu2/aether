/**
 * 프로젝트 패널 「파일」 탭의 폴더 트리 라우트(GET /api/files/:id/tree) — 모델 호출 0. 임시 폴더만 쓴다.
 * 1단계 자식만, 폴더 먼저·이름순, 비밀·보호 항목과 링크 제외, 경로 이탈 차단, 500개 상한, 홈 폴더의 숨김 이름 가림을 본다.
 */
import assert from "node:assert";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-tree-data-")));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-tree-root-")));
process.env.AETHER_DATA_DIR = DATA;
process.env.AETHER_PROJECT_ROOT = ROOT;

const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("project_files_tree");
const store = await import("../sessions/persistence");
const express = (await import("express")).default;
const { filesRouter, MAX_TREE_ENTRIES } = await import("../routes/files");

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
function put(dir: string, rel: string, text = "x\n") {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}
function newSession(cwd: string): string {
  const id = randomUUID();
  fs.mkdirSync(path.join(DATA, id), { recursive: true });
  fs.writeFileSync(path.join(DATA, id, "meta.json"), JSON.stringify({ id, cwd, provider: "claude", name: "트리", createdAt: Date.now() - 1000 }));
  store.appendEvent(id, { seq: 1, ts: Date.now(), kind: "status", status: "completed" } as never);
  return id;
}

// 일반 저장소 폴더
const repo = path.join(ROOT, "my-app");
put(repo, "src/b.ts", "b");
put(repo, "src/A.ts", "aaa");
put(repo, "src/deep/c.ts");
put(repo, "zeta.txt", "z");
put(repo, "Alpha.md", "alpha");
put(repo, ".gitignore", "dist\n");
put(repo, ".env", "KEY=1\n");
put(repo, ".env.local", "KEY=2\n");
put(repo, ".git/HEAD", "ref\n");
put(repo, "node_modules/pkg/index.js");
put(repo, "docs/readme.md");
const outside = path.join(ROOT, "outside");
put(outside, "secret.txt", "no");
fs.symlinkSync(outside, path.join(repo, "link-dir"));
fs.symlinkSync(path.join(outside, "secret.txt"), path.join(repo, "link-file.txt"));
// 500개 초과 폴더
const big = path.join(ROOT, "big");
for (let i = 0; i < MAX_TREE_ENTRIES + 20; i++) put(big, `f${String(i).padStart(4, "0")}.txt`, "");
// 홈 폴더(HOME을 임시 폴더로 바꿔 isHomeFolder가 참이 되게 한다)
const home = path.join(ROOT, "home");
put(home, "visible.txt");
put(home, "Documents/note.md");
put(home, ".zshrc", "alias a=b\n");
put(home, ".config/x.toml");

const repoId = newSession(repo);
const bigId = newSession(big);
const homeId = newSession(home);
sessionManager.restoreFromDisk();

const app = express();
app.use("/api/files", filesRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/files`;
const tree = async (id: string, dir?: string) => {
  const r = await fetch(`${base}/${id}/tree${dir === undefined ? "" : `?dir=${encodeURIComponent(dir)}`}`);
  return { status: r.status, json: (await r.json()) as any };
};
const names = (r: { json: any }) => (r.json.entries as { name: string }[]).map((e) => e.name);

console.log("\n=== 루트 조회 ===");
{
  const r = await tree(repoId);
  eq("루트 200", r.status, 200);
  eq("dir은 빈 문자열", r.json.dir, "");
  // 폴더 먼저(대소문자 무시 이름순), 파일 다음. 일반 저장소의 .gitignore는 보인다.
  eq("폴더 먼저·이름순 정렬, 비밀·링크 제외", names(r), ["docs", "src", ".gitignore", "Alpha.md", "zeta.txt"]);
  check(r.json.entries.every((e: any) => e.kind === "dir" || typeof e.size === "number"), "파일에는 크기가 있다");
  check(r.json.entries.filter((e: any) => e.kind === "dir").every((e: any) => e.size === undefined), "폴더에는 크기가 없다");
  eq("깊은 파일은 루트에 안 나온다(1단계만)", names(r).includes("c.ts"), false);
  eq("truncated 아님", r.json.truncated, false);
  const q = await tree(repoId, "");
  eq("dir=빈 문자열도 루트", names(q), names(r));
}

console.log("\n=== 하위 폴더 지연 조회 ===");
{
  let r = await tree(repoId, "src");
  eq("src 항목", names(r), ["deep", "A.ts", "b.ts"]);
  eq("경로는 루트 기준 상대", r.json.entries.map((e: any) => e.path), ["src/deep", "src/A.ts", "src/b.ts"]);
  eq("A.ts 크기", r.json.entries.find((e: any) => e.name === "A.ts").size, 3);
  r = await tree(repoId, "src/deep/");
  eq("끝 슬래시는 무시하고 dir을 정리해 돌려준다", [r.status, r.json.dir, names(r)], [200, "src/deep", ["c.ts"]]);
}

console.log("\n=== 차단 ===");
{
  for (const dir of [".git", "node_modules", ".env", "src/../.git", "../outside", "link-dir"]) {
    const r = await tree(repoId, dir);
    check(r.status === 400, `dir=${dir} → 400`, r);
  }
  // 앞 슬래시는 떼므로 절대 경로도 작업 폴더 안의 없는 경로가 될 뿐 밖으로 나가지 않는다.
  const abs = await tree(repoId, "/etc");
  check(abs.status === 404 || abs.status === 400, "dir=/etc 는 폴더 밖을 열지 못한다", abs);
  eq("없는 폴더 400 또는 404", [400, 404].includes((await tree(repoId, "nope")).status), true);
  eq("파일을 폴더로 조회하면 400", (await tree(repoId, "zeta.txt")).status, 400);
  eq("없는 세션 404", (await tree(randomUUID())).status, 404);
  eq("잘못된 id 404", (await tree("not-an-id")).status, 404);
}

console.log("\n=== 500개 상한 ===");
{
  const r = await tree(bigId);
  eq("상한까지만 돌려준다", r.json.entries.length, MAX_TREE_ENTRIES);
  eq("truncated 참", r.json.truncated, true);
  eq("이름순 앞쪽이 남는다", r.json.entries[0].name, "f0000.txt");
}

console.log("\n=== 홈 폴더의 숨김 이름 ===");
{
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const r = await tree(homeId);
    eq("홈에서는 점 이름을 가린다", names(r), ["Documents", "visible.txt"]);
  } finally {
    process.env.HOME = prevHome;
  }
  const notHome = await tree(homeId);
  eq("홈이 아니면 같은 폴더도 점 이름(.zshrc)이 보인다", names(notHome).includes(".zshrc"), true);
}

server.close();
console.log(`\n${fail === 0 ? "✅" : "❌"} project_files_tree: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
