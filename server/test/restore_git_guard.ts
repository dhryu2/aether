/**
 * 되돌리기 복원·git 설정 보호·민감 경로 판정 — 모델 호출 0.
 * 링크·비밀·.git 내부로는 복원하지 않고, 저장소 설정의 외부 프로그램은 실행되지 않는다.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-b1-")));
process.env.AETHER_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "aether-b1-data-"));
process.env.AETHER_PROJECT_ROOT = T;
process.env.AETHER_WORKTREE_DIR = path.join(T, "wt");
process.env.AETHER_JWT_SECRET = "dummy-dummy-dummy-dummy-dummy-dummy";
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid",
});

const { applyRestore, checkpointsForApproval } = await import("../sessions/rewind");
const { isSecretPath } = await import("../sessions/secretPaths");
const { readBefore } = await import("../sessions/mutationPreview");
const { commitProjectChanges, readProjectGitStatus, readProjectGitDiff } = await import("../sessions/projectGit");

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 240)}`}`);
  cond ? pass++ : fail++;
}
const note = (p: string, before: string | null, over: object = {}) => ({ seq: 1, path: p, before, isCreate: before === null, ok: true, wholeFile: true as const, ...over });
const read = (p: string) => fs.readFileSync(p, "utf8");

console.log("복원: 정상 흐름");
{
  const d = fs.mkdtempSync(path.join(T, "ok-"));
  fs.writeFileSync(path.join(d, "a.txt"), "새 내용");
  fs.writeFileSync(path.join(d, "made.txt"), "만든 파일");
  const r = applyRestore(d, [note("a.txt", "원래 내용", { mode: 0o640 }), note("made.txt", null), note("sub/deep.txt", "깊은 곳")]);
  check(r.restored.length === 3 && r.failed.length === 0, "세 파일 모두 복원", r);
  check(read(path.join(d, "a.txt")) === "원래 내용" && (fs.statSync(path.join(d, "a.txt")).mode & 0o777) === 0o640, "내용과 권한이 돌아온다");
  check(!fs.existsSync(path.join(d, "made.txt")), "새로 만든 파일은 지워진다");
  check(read(path.join(d, "sub/deep.txt")) === "깊은 곳", "없는 폴더도 만든다");
  check(fs.readdirSync(d).every((n) => !n.endsWith(".tmp")), "임시 파일이 남지 않는다");
}

console.log("복원: 링크·비밀·.git 거절");
{
  const d = fs.mkdtempSync(path.join(T, "bad-"));
  const outside = path.join(T, "outside-target.txt");
  fs.writeFileSync(outside, "밖의 파일");
  fs.writeFileSync(path.join(d, "real.txt"), "안의 파일");
  fs.symlinkSync(outside, path.join(d, "link-out.txt"));
  fs.symlinkSync(path.join(d, "real.txt"), path.join(d, "link-in.txt"));
  fs.mkdirSync(path.join(d, "dirreal"));
  fs.symlinkSync(path.join(d, "dirreal"), path.join(d, "dirlink"));
  fs.mkdirSync(path.join(d, ".git"));
  fs.writeFileSync(path.join(d, ".git", "config"), "keep");
  fs.writeFileSync(path.join(d, ".env"), "SECRET=1");
  fs.mkdirSync(path.join(d, ".kube"));
  fs.writeFileSync(path.join(d, ".kube", "config"), "kube");
  fs.mkdirSync(path.join(d, "adir"));
  const r = applyRestore(d, [
    note("link-out.txt", "덮어쓰기"), note("link-in.txt", "덮어쓰기"), note("dirlink/x.txt", "덮어쓰기"),
    note(".git/config", "악성"), note(".GIT/config", "악성"), note(".env", "악성"), note(".kube/config", "악성"),
    note("link-out.txt", null), note("adir", "x"), note("ok.txt", "정상"),
  ]);
  check(read(outside) === "밖의 파일", "링크 대상(밖)은 그대로");
  check(read(path.join(d, "real.txt")) === "안의 파일", "링크 대상(안)도 그대로");
  check(fs.lstatSync(path.join(d, "link-out.txt")).isSymbolicLink(), "링크는 삭제·교체되지 않는다");
  check(!fs.existsSync(path.join(d, "dirreal", "x.txt")), "링크 폴더 아래로 쓰지 않는다");
  check(read(path.join(d, ".git", "config")) === "keep" && read(path.join(d, ".env")) === "SECRET=1" && read(path.join(d, ".kube", "config")) === "kube", ".git·비밀 파일은 그대로");
  check(r.restored.join() === "ok.txt" && r.failed.length === 9, "정상 파일만 복원되고 나머지는 건너뜀", r);
  check(r.failed.find((f) => f.path === ".git/config")?.reason === "secret" && r.failed.find((f) => f.path === "link-in.txt")?.reason === "outside", "건너뜀 사유가 붙는다");
}

console.log("복원: 작업 폴더가 없거나 보호 폴더");
{
  const r = applyRestore(path.join(T, "nope"), [note("a.txt", "x")]);
  check(r.restored.length === 0 && r.failed.length === 1, "없는 폴더에는 쓰지 않는다");
  check(!fs.existsSync(path.join(T, "nope")), "폴더를 다시 만들지 않는다");
}

console.log("기록 단계도 링크·비밀 거절");
{
  const d = fs.mkdtempSync(path.join(T, "ck-"));
  fs.mkdirSync(path.join(d, ".git"));
  fs.writeFileSync(path.join(d, ".git", "HEAD"), "ref");
  fs.writeFileSync(path.join(d, "t.txt"), "t");
  fs.symlinkSync(path.join(d, "t.txt"), path.join(d, "l.txt"));
  const n = checkpointsForApproval(1, { kind: "write", path: "x", files: [{ path: ".git/HEAD" }, { path: "l.txt" }, { path: "t.txt" }] } as never, d);
  check(n[0].skip === "secret" && n[1].skip === "outside" && n[2].ok === true, ".git·링크는 기록하지 않고 일반 파일만 기록", n.map((x) => x.skip ?? "ok"));
}

console.log("readBefore: 링크 거절·읽은 만큼만");
{
  const f = path.join(T, "rb.txt");
  fs.writeFileSync(f, "abc");
  fs.symlinkSync(f, path.join(T, "rb-link"));
  check(readBefore(f).before === "abc", "일반 파일은 읽는다");
  let threw = false;
  try { readBefore(path.join(T, "rb-link")); } catch { threw = true; }
  check(threw, "링크는 따라가지 않는다");
  check(readBefore(path.join(T, "none")).isCreate === true, "없는 파일은 신규");
}

console.log("비밀 경로 보강");
check(isSecretPath(".kube/config") && isSecretPath("a/.azure/x") && isSecretPath("h/.config/gcloud/x.json") && isSecretPath(".config/gh/hosts.yml"), "kube·azure·gcloud·gh");
check(!isSecretPath("src/config/app.ts"), "일반 경로는 통과");

console.log("git 설정 보호");
{
  const LOG = path.join(T, "marks.log");
  fs.writeFileSync(LOG, "");
  const MARK = path.join(T, "mark.sh");
  fs.writeFileSync(MARK, `#!/bin/sh\necho "$1" >> ${LOG}\ncat > /dev/null 2>&1\nexit 0\n`, { mode: 0o755 });
  const marks = () => { const m = fs.readFileSync(LOG, "utf8").split("\n").filter(Boolean); fs.writeFileSync(LOG, ""); return m; };
  const g = (a: string[], cwd: string) => spawnSync("git", a, { cwd, encoding: "utf8" });
  const r = fs.realpathSync(fs.mkdtempSync(path.join(T, "g-")));
  g(["init", "-q", "-b", "main"], r);
  fs.writeFileSync(path.join(r, "a.txt"), "base\n");
  g(["add", "a.txt"], r);
  g(["commit", "-q", "-m", "i"], r);
  fs.appendFileSync(path.join(r, ".git", "config"),
    `[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = ${MARK} gpg\n[diff]\n\texternal = ${MARK} ext\n[diff "x"]\n\ttextconv = ${MARK} tc\n\tcommand = ${MARK} cmd\n[core]\n\tsshCommand = ${MARK} ssh\n\teditor = ${MARK} edit\n\tpager = ${MARK} pager\n\taskPass = ${MARK} ask\n\talternateRefsCommand = ${MARK} alt\n[credential]\n\thelper = ${MARK} cred\n`);
  fs.writeFileSync(path.join(r, ".git", "info", "attributes"), "* diff=x\n");
  fs.writeFileSync(path.join(r, "a.txt"), "changed\n");
  const st = await readProjectGitStatus(r);
  check(st.unstaged.length === 1, "상태를 읽는다", st.unstaged);
  const d = await readProjectGitDiff(r, "a.txt", false);
  check(!!d?.hunks?.length, "diff를 읽는다");
  g(["add", "a.txt"], r);
  const staged = await readProjectGitDiff(r, "a.txt", true);
  check(!!staged?.hunks?.length, "스테이징 diff를 읽는다");
  const hash = await commitProjectChanges(r, "변경").catch((e) => `ERR ${e}`);
  check(/^[0-9a-f]{40}/.test(hash), "서명 설정이 있어도 커밋된다", hash);
  check(marks().length === 0, "저장소 설정의 외부 프로그램이 하나도 실행되지 않는다", marks());
}

console.log(`\n${pass} 통과, ${fail} 실패`);
process.exit(fail ? 1 : 0);
