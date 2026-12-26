/**
 * 사용자 말 직전의 작업 폴더를 찍고 되돌리는 시험. 모델 호출 0. 임시 저장소만 쓴다.
 * 승인 카드를 거치지 않은 변경(자동 승인 편집, 셸 명령)을 흉내 내려고 파일을 직접 고친다.
 */
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-snapshot-")));
const ROOT = path.join(TMP, "root");
fs.mkdirSync(ROOT);
process.env.AETHER_DATA_DIR = path.join(TMP, "data");
fs.mkdirSync(process.env.AETHER_DATA_DIR);
process.env.AETHER_AUTH_MODE = "off";
process.env.AETHER_PROJECT_ROOT = ROOT;
process.env.AETHER_ALLOWED_ROOTS = ROOT;
process.env.GIT_CONFIG_GLOBAL = path.join(TMP, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = Test\n\temail = test@example.com\n");

const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("turn_snapshot");
const { config } = await import("../config");
const store = await import("../sessions/persistence");
const snap = await import("../sessions/turnSnapshot");
const { __registerProviderForTest } = await import("../providers/registry");
const mock = await import("./support/mockProvider");
__registerProviderForTest(mock.mockEntry);

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 400)}`}`);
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
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
async function waitUntil(cond: () => boolean, ms = 5000) {
  for (const t0 = Date.now(); !cond() && Date.now() - t0 < ms; ) await new Promise((r) => setTimeout(r, 10));
  return cond();
}
/** 폴더 전체의 상대 경로 → 권한과 내용 지문. */
function fingerprint(dir: string, skip: (rel: string) => boolean = () => false): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const abs = path.join(e.parentPath, e.name);
    const rel = path.relative(dir, abs);
    if (skip(rel)) continue;
    const s = fs.lstatSync(abs);
    out[rel] = e.isSymbolicLink() ? `link:${fs.readlinkSync(abs)}` : e.isDirectory() ? "dir" : `${(s.mode & 0o777).toString(8)}:${createHash("sha256").update(fs.readFileSync(abs)).digest("hex")}`;
  }
  return out;
}
/** 두 지문에서 다른 항목만. */
const differs = (a: Record<string, string>, b: Record<string, string>) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).map((k) => [k, a[k], b[k]]);
const tree = (repo: string) => fingerprint(repo, (rel) => rel === ".git" || rel.startsWith(`.git${path.sep}`));

let n = 0;
function makeRepo(setup?: (repo: string) => void): { repo: string; put: (rel: string, data: string | Buffer, mode?: number) => void } {
  const repo = path.join(ROOT, `my-app-${++n}`);
  fs.mkdirSync(repo);
  const put = (rel: string, data: string | Buffer, mode?: number) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), data);
    if (mode !== undefined) fs.chmodSync(path.join(repo, rel), mode);
  };
  git(repo, "init", "-q", "-b", "main");
  put(".gitignore", ".env\nbuild/\n");
  put("clean.txt", "clean\n");
  put("dirty.txt", "committed\n");
  put("gone.txt", "gone\n");
  put("run.sh", "#!/bin/sh\n", 0o755);
  put("한글 이름.txt", "이름\n");
  put("dir/a.txt", "a\n");
  setup?.(repo);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  return { repo, put };
}
const open = (cwd: string) => sessionManager.create({ cwd, provider: mock.MOCK_PROVIDER });
type Live = ReturnType<typeof open>;
async function say({ id }: Live, text: string): Promise<number> {
  const live = sessionManager.getOrResume(id)!; // 되돌린 세션은 실행기가 끝나 있어 새 객체로 깨운다
  await live.push(text);
  await waitUntil(() => !live.isTurnOpen);
  return store.readRecentEvents(live.id).filter((e) => e.kind === "user_msg").at(-1)!.seq;
}
const snapDir = (id: string) => path.join(config.dataDir, id, "snapshots");
const seqsOf = (id: string) => fs.readdirSync(snapDir(id)).filter((f) => f.endsWith(".json"));
const blobsOf = (id: string) => fs.readdirSync(path.join(snapDir(id), "blobs"));

try {
  console.log("\n=== 승인 없이 바뀐 파일을 정확히 되돌린다 ===");
  {
    const { repo, put } = makeRepo();
    // 말을 보내기 전의 상태: 고친 파일, 새 파일, 지운 파일, 스테이징한 파일, 무시하는 파일이 섞여 있다.
    const binary = Buffer.from([0, 255, 254, 10, 13, 128]);
    put("dirty.txt", "edited before\n");
    put("untracked.bin", binary, 0o600);
    put("moveme.txt", "move me\n");
    put("staged.txt", "staged\n");
    git(repo, "add", "staged.txt");
    fs.rmSync(path.join(repo, "gone.txt"));
    put(".env", "NAME=before\n");
    put("build/out.js", "old\n");
    const before = tree(repo);
    const gitBefore = fingerprint(path.join(repo, ".git"));

    const live = open(repo);
    const seq = await say(live, "고쳐 줘");
    check(fs.existsSync(path.join(snapDir(live.id), `${seq}.json`)), "사용자 말마다 스냅샷이 생긴다");
    eq("커밋과 같은 파일은 복사하지 않는다", blobsOf(live.id).length, 4);

    put("dirty.txt", "changed again\n");
    put("untracked.bin", "overwritten");
    put("staged.txt", "changed\n");
    put("gone.txt", "came back\n");
    put("new.txt", "new\n");
    put("made/deep/new.txt", "new\n");
    fs.chmodSync(path.join(repo, "run.sh"), 0o644);
    fs.rmSync(path.join(repo, "한글 이름.txt"));
    execFileSync("/bin/sh", ["-c", "rm -rf dir && echo file > dir && mv moveme.txt moved.txt && mv clean.txt clean2.txt"], { cwd: repo });
    put(".env", "NAME=after\n");
    put("build/out.js", "new\n");

    const changed = tree(repo);
    const preview = await sessionManager.rewindPreview(live.id, seq);
    eq("미리보기는 아무것도 바꾸지 않는다", tree(repo), changed);
    check(preview.snapshot === true && preview.skipped.length === 0 && preview.unbacked.length === 0, "스냅샷으로 되돌린다고 알린다", preview);
    eq("지울 파일을 따로 알린다", [...(preview.removes ?? [])].sort(), ["clean2.txt", "dir", "gone.txt", "made/deep/new.txt", "moved.txt", "new.txt"]);

    const result = await sessionManager.rewind(live.id, seq, true);
    eq("못 되돌린 파일이 없다", result.skipped, []);
    const expected = { ...before, ".env": changed[".env"], "build/out.js": changed["build/out.js"] };
    eq("무시하는 파일만 빼고 직전 상태와 똑같다(내용, 권한, 빈 폴더까지)", differs(tree(repo), expected), []);
    eq("무시하는 파일은 그대로 둔다", fs.readFileSync(path.join(repo, ".env"), "utf8"), "NAME=after\n");
    eq("사용자 .git은 한 바이트도 바뀌지 않는다", fingerprint(path.join(repo, ".git")), gitBefore);
    sessionManager.delete(live.id, { purge: true });
    check(!fs.existsSync(snapDir(live.id)), "세션을 지우면 스냅샷도 지워진다");
  }

  console.log("\n=== 커밋과 중간 지점 ===");
  {
    const { repo, put } = makeRepo();
    const live = open(repo);
    const first = await say(live, "하나");
    put("clean.txt", "one\n");
    put("one.txt", "1\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "work");
    const head = git(repo, "rev-parse", "HEAD");
    const mid = tree(repo);
    const second = await say(live, "둘");
    put("clean.txt", "two\n");
    put("two.txt", "2\n");
    await sessionManager.rewind(live.id, second, true);
    eq("두 번째 말 직전으로", tree(repo), mid);
    await sessionManager.rewind(live.id, first, true);
    eq("그 사이 커밋했어도 첫 말 직전 파일로", [fs.readFileSync(path.join(repo, "clean.txt"), "utf8"), fs.existsSync(path.join(repo, "one.txt"))], ["clean\n", false]);
    eq("커밋은 되돌리지 않는다", git(repo, "rev-parse", "HEAD"), head);

    const third = await say(live, "셋");
    put("clean.txt", "three\n");
    await sessionManager.rewind(live.id, third, false);
    eq("대화만 되돌리면 파일은 그대로다", fs.readFileSync(path.join(repo, "clean.txt"), "utf8"), "three\n");
    sessionManager.delete(live.id, { purge: true });
  }

  console.log("\n=== 되돌리지 않는 파일 ===");
  {
    const { repo, put } = makeRepo((dir) => fs.writeFileSync(path.join(dir, "id_rsa"), "example\n"));
    const outside = path.join(TMP, "outside.txt");
    fs.writeFileSync(outside, "outside\n");
    put("big.dat", Buffer.alloc(10 * 1024 * 1024 + 1));
    put("hidden.log", "log\n");
    fs.appendFileSync(path.join(repo, ".gitignore"), "hidden.log\n");
    const live = open(repo);
    const seq = await say(live, "해 줘");
    put("id_rsa", "changed\n");
    put("big.dat", "small\n");
    fs.rmSync(path.join(repo, "clean.txt"));
    fs.symlinkSync(outside, path.join(repo, "clean.txt"));
    put(".gitignore", ".env\nbuild/\n"); // 무시하던 파일이 이제 새 파일처럼 보인다
    fs.appendFileSync(path.join(repo, "dirty.txt"), "more\n");
    fs.renameSync(path.join(repo, "dirty.txt"), path.join(repo, "moved.txt")); // 고친 뒤 옮긴 파일은 원래 있던 파일과 가릴 수 없다
    const preview = await sessionManager.rewindPreview(live.id, seq);
    eq("못 되돌리는 파일과 이유", preview.skipped, [{ path: "big.dat", reason: "truncated" }, { path: "clean.txt", reason: "outside" }, { path: "hidden.log", reason: "unknown" }, { path: "id_rsa", reason: "secret" }, { path: "moved.txt", reason: "unknown" }]);
    const result = await sessionManager.rewind(live.id, seq, true);
    eq("못 되돌린 파일을 결과에도 적는다", result.skipped, preview.skipped);
    eq("찍기 전부터 있던 무시 파일을 지우지 않는다", fs.readFileSync(path.join(repo, "hidden.log"), "utf8"), "log\n");
    eq("링크를 따라 밖에 쓰지 않는다", fs.readFileSync(outside, "utf8"), "outside\n");
    check(!fs.readdirSync(path.join(snapDir(live.id), "blobs")).some((f) => fs.readFileSync(path.join(snapDir(live.id), "blobs", f), "utf8").includes("example")), "비밀 파일의 내용은 저장하지 않는다");
    sessionManager.delete(live.id, { purge: true });
  }

  console.log("\n=== 같은 폴더의 다른 세션 ===");
  {
    const { repo, put } = makeRepo();
    const mine = open(repo);
    const other = open(path.join(repo, "dir"));
    const seq = await say(mine, "내 일");
    put("clean.txt", "mine\n");
    check((await sessionManager.rewindPreview(mine.id, seq)).snapshot === true, "말을 받은 적 없는 세션은 막지 않는다");
    await say(other, "남의 일"); // 하위 폴더에서 일하는 다른 세션
    put("theirs.txt", "theirs\n");
    const changed = tree(repo);
    const preview = await sessionManager.rewindPreview(mine.id, seq);
    check(preview.sharedCwd === true && !preview.snapshot && preview.restore.length === 0, "미리보기가 이유를 알린다", preview);
    const result = await sessionManager.rewind(mine.id, seq, true);
    check(result.sharedCwd === true, "되돌린 결과도 이유를 알린다", result);
    eq("남의 작업이 섞인 폴더는 건드리지 않는다", tree(repo), changed);

    mock.mockState.manualReply = true;
    await sessionManager.getOrResume(other.id)!.push("오래 걸리는 일");
    mock.mockState.manualReply = false;
    const during = await say(mine, "그 사이 내 일");
    check(await waitUntil(() => sessionManager.get(other.id)!.isTurnOpen), "다른 세션이 일하는 중이다");
    check((await sessionManager.rewindPreview(mine.id, during)).sharedCwd === true, "찍을 때 남이 일하고 있었으면 되돌리지 않는다");
    for (const s of [mine, other]) sessionManager.delete(s.id, { purge: true });

    const [a, b] = [makeRepo(), makeRepo()];
    const [x, y] = [open(a.repo), open(b.repo)];
    const s1 = await say(x, "하나");
    await say(y, "둘");
    check((await sessionManager.rewindPreview(x.id, s1)).snapshot === true, "다른 폴더의 세션은 막지 않는다");
    for (const s of [x, y]) sessionManager.delete(s.id, { purge: true });
  }

  console.log("\n=== 지우면 되찾을 수 없는 파일 ===");
  {
    const { repo, put } = makeRepo();
    put("Notes.txt", "notes\n");
    put("dirty.txt", "edited\n");
    fs.appendFileSync(path.join(repo, ".gitignore"), "hidden.json\nonly/*.log\n");
    put("hidden.json", "old\n");
    put("build/out.js", "old\n");
    put("only/a.log", "log\n");
    const live = open(repo);
    const seq = await say(live, "해 줘");
    fs.renameSync(path.join(repo, "Notes.txt"), path.join(repo, "notes.txt")); // 대소문자만 바꾼 이름
    fs.renameSync(path.join(repo, "dirty.txt"), path.join(repo, "Dirty.txt"));
    put("tmp", "saved by rename\n"); // 임시 파일에 쓰고 이름을 바꿔 저장하면 생성 시각이 새것이다
    fs.renameSync(path.join(repo, "tmp"), path.join(repo, "hidden.json"));
    put("build/fresh.js", "fresh\n");
    put("only/new.txt", "new\n");
    put(".gitignore", "");
    await sessionManager.rewind(live.id, seq, true);
    const read = (rel: string) => fs.readFileSync(path.join(repo, rel), "utf8");
    eq("대소문자만 바꾼 파일을 잃지 않는다", [read("Notes.txt"), read("dirty.txt")], ["notes\n", "edited\n"]);
    eq("찍을 때 무시하던 파일은 규칙이 바뀌어도 지우지 않는다", [read("hidden.json"), read("build/fresh.js"), read("only/a.log")], ["saved by rename\n", "fresh\n", "log\n"]);
    check(!fs.existsSync(path.join(repo, "only/new.txt")), "무시 파일만 있던 폴더에 생긴 새 파일은 지운다");

    const at = await say(live, "또");
    put("clean.txt", "agent\n");
    put("made.txt", "agent\n");
    const plan = (await snap.planSnapshot(live.id, repo, at, () => false))!;
    put("clean.txt", "someone else\n");
    put("made.txt", "someone else\n");
    const r = await snap.restoreSnapshot(repo, plan);
    eq("계획한 뒤에 바뀐 파일은 덮거나 지우지 않는다", [read("clean.txt"), read("made.txt"), r.skipped.map((f) => f.path).sort()], ["someone else\n", "someone else\n", ["clean.txt", "made.txt"]]);
    sessionManager.delete(live.id, { purge: true });
  }
  {
    const { repo, put } = makeRepo();
    const [mine, other] = [open(repo), open(repo)];
    const seq = await say(mine, "내 일");
    await new Promise((r) => setTimeout(r, 5));
    await say(other, "남의 일");
    put("theirs.txt", "theirs\n");
    sessionManager.delete(other.id, { purge: true });
    const result = await sessionManager.rewind(mine.id, seq, true);
    check(result.sharedCwd === true && fs.existsSync(path.join(repo, "theirs.txt")), "지워진 세션이 만든 파일도 덮지 않는다", result);
    sessionManager.delete(mine.id, { purge: true });
  }

  console.log("\n=== 확인창을 띄운 뒤 바뀐 것 ===");
  {
    const { repo, put } = makeRepo();
    const live = open(repo);
    const seq = await say(live, "고쳐 줘");
    put("clean.txt", "agent\n");
    const { planKey } = await sessionManager.rewindPreview(live.id, seq);
    put("내 메모.md", "mine\n");
    const code = await sessionManager.rewind(live.id, seq, true, planKey).then(() => "ok", (e: { code?: string }) => e.code);
    eq("그 사이 생긴 파일이 있으면 아무것도 바꾸지 않는다", [code, fs.readFileSync(path.join(repo, "내 메모.md"), "utf8"), fs.readFileSync(path.join(repo, "clean.txt"), "utf8")], ["changed", "mine\n", "agent\n"]);
    check(sessionManager.get(live.id)?.isEnded === false, "거절해도 세션은 그대로 쓸 수 있다");
    await sessionManager.rewind(live.id, seq, true, (await sessionManager.rewindPreview(live.id, seq)).planKey);
    eq("다시 확인하면 되돌린다", [fs.readFileSync(path.join(repo, "clean.txt"), "utf8"), fs.existsSync(path.join(repo, "내 메모.md"))], ["clean\n", false]);
    sessionManager.delete(live.id, { purge: true });
  }
  {
    const { repo, put } = makeRepo((dir) => fs.writeFileSync(path.join(dir, "config.json"), "{}\n"));
    const live = open(repo);
    const seq = await say(live, "설정 파일을 빼 줘");
    git(repo, "rm", "-q", "--cached", "config.json");
    put(".gitignore", ".env\nbuild/\nconfig.json\n");
    git(repo, "commit", "-qam", "ignore config");
    put("config.json", "USER-VALUE\n");
    const r = await sessionManager.rewind(live.id, seq, true);
    eq("이제 무시하는 파일은 덮지 않고 알린다", [fs.readFileSync(path.join(repo, "config.json"), "utf8"), r.skipped.map((f) => f.path)], ["USER-VALUE\n", ["config.json"]]);
    sessionManager.delete(live.id, { purge: true });
  }
  {
    const { repo, put } = makeRepo();
    const live = open(repo);
    const seq = await say(live, "하나");
    eq("브랜치가 같으면 알리지 않는다", (await sessionManager.rewindPreview(live.id, seq)).branchChanged, undefined);
    git(repo, "switch", "-qc", "feature");
    put("only.txt", "x\n");
    eq("브랜치가 바뀌었으면 확인창에 알린다", (await sessionManager.rewindPreview(live.id, seq)).branchChanged, { from: "main", to: "feature" });
    sessionManager.delete(live.id, { purge: true });
  }
  {
    // 디스크에 풀어쓴 꼴로 저장된 한글 이름. git은 모아쓴 꼴로 답한다(맥).
    const name = "풀어쓴 이름.txt".normalize("NFD");
    const { repo, put } = makeRepo((dir) => fs.writeFileSync(path.join(dir, name), "old\n"));
    const live = open(repo);
    const seq = await say(live, "고쳐 줘");
    put(name, "new\n");
    const r = await sessionManager.rewind(live.id, seq, true);
    eq("풀어쓴 한글 이름도 되돌린다", [fs.readFileSync(path.join(repo, name), "utf8"), r.skipped], ["old\n", []]);
    sessionManager.delete(live.id, { purge: true });
  }

  console.log("\n=== 찍는 동안 ===");
  {
    const { repo } = makeRepo();
    const live = open(repo);
    const pushes = mock.mockState.pushCalls;
    const sending = Promise.resolve(live.push("위험한 일")).then(() => "sent", () => "stopped");
    await live.interrupt();
    eq("찍는 사이 멈추면 기록도 전달도 하지 않는다", [await sending, mock.mockState.pushCalls - pushes, store.readRecentEvents(live.id).filter((e) => e.kind === "user_msg").length], ["stopped", 0, 0]);
    await say(live, "다시");
    eq("다음 말은 정상으로 나간다", mock.mockState.pushCalls - pushes, 1);
    sessionManager.delete(live.id, { purge: true });
  }
  {
    const { repo } = makeRepo();
    const live = open(repo);
    const seq = await say(live, "하나");
    const texts = () => store.readRecentEvents(live.id).filter((e) => e.kind === "user_msg").length;
    const refused = (p: Promise<unknown> | void) => Promise.resolve(p).then(() => false, () => true);
    const sending = live.push("둘", undefined, undefined, "msg-2");
    check(await refused(live.rewind(seq)), "보내는 중에는 되돌리지 않는다");
    await sending;
    await waitUntil(() => !live.isTurnOpen);
    const pushes = mock.mockState.pushCalls;
    const lost = live.push("셋", undefined, undefined, "msg-3");
    await mock.lastMockRuntime!.dispose();
    check(await refused(lost as Promise<unknown>) && texts() === 2 && mock.mockState.pushCalls === pushes, "찍는 사이 실행기가 끝나면 기록하지 않고 실패로 답한다");
    const again = sessionManager.getOrResume(live.id);
    check((await again.push("셋", undefined, undefined, "msg-3")) !== "duplicate" && texts() === 3 && mock.mockState.pushCalls === pushes + 1, "같은 말을 다시 보내면 전달된다");
    await waitUntil(() => !again.isTurnOpen);
    sessionManager.delete(live.id, { purge: true });
  }

  console.log("\n=== 최근 30개만 남긴다 ===");
  {
    const { repo, put } = makeRepo();
    const live = open(repo);
    let last = 0;
    for (let i = 0; i < snap.MAX_TURN_SNAPSHOTS + 3; i++) {
      put("dirty.txt", `turn ${i}\n`);
      last = await say(live, `말 ${i}`);
    }
    eq("기록 30개, 내용 30개", [seqsOf(live.id).length, blobsOf(live.id).length], [30, 30]);
    const users = store.readEventsSince(live.id, 0).filter((e) => e.kind === "user_msg").map((e) => e.seq);
    check(!(await sessionManager.rewindPreview(live.id, users[0])).snapshot, "지워진 지점은 승인 기록으로 물러난다");
    put("dirty.txt", "after\n");
    await sessionManager.rewind(live.id, users[3], true);
    eq("남은 가장 오래된 지점으로는 되돌아간다", fs.readFileSync(path.join(repo, "dirty.txt"), "utf8"), "turn 3\n");
    check(last > 0 && !fs.readdirSync(snapDir(live.id)).some((f) => f.endsWith(".tmp")), "임시 파일을 남기지 않는다");
    sessionManager.setArchived(live.id, true);
    check(!fs.existsSync(snapDir(live.id)), "보관하면 스냅샷을 지운다");
    sessionManager.delete(live.id, { purge: true });
  }

  console.log("\n=== 찍을 수 없는 폴더 ===");
  {
    const plain = path.join(ROOT, "plain");
    fs.mkdirSync(plain);
    const live = open(plain);
    const seq = await say(live, "안녕");
    check(!fs.existsSync(snapDir(live.id)) && !(await sessionManager.rewindPreview(live.id, seq)).snapshot, "git 저장소가 아니면 찍지 않고 말은 그대로 보낸다");
    sessionManager.delete(live.id, { purge: true });

    const empty = path.join(ROOT, "empty");
    fs.mkdirSync(empty);
    git(empty, "init", "-q");
    fs.writeFileSync(path.join(empty, "a.txt"), "a\n");
    const s = open(empty);
    const at = await say(s, "첫 커밋 전");
    fs.writeFileSync(path.join(empty, "a.txt"), "b\n");
    fs.writeFileSync(path.join(empty, "b.txt"), "b\n");
    await sessionManager.rewind(s.id, at, true);
    eq("첫 커밋 전 저장소도 되돌린다", [fs.readFileSync(path.join(empty, "a.txt"), "utf8"), fs.existsSync(path.join(empty, "b.txt"))], ["a\n", false]);
    sessionManager.delete(s.id, { purge: true });
  }
} finally {
  for (const s of sessionManager.all()) sessionManager.delete(s.id, { purge: true });
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log(`\nturn_snapshot: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
