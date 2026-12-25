/**
 * 작업 복사본 간 충돌 예보 — 모델 호출 0.
 *
 * 같은 원 폴더에서 갈라진 복사본들의 겹침과 충돌을 가리고, 계산이 아무것도 쓰지 않는지 본다.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-wtc-")));
process.env.AETHER_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "aether-wtc-data-"));
process.env.AETHER_PROJECT_ROOT = T;
process.env.AETHER_WORKTREE_DIR = path.join(T, "wt");
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid",
});
const { prepareIsolatedWorkspace, applyIsolatedWorkspace } = await import("../sessions/isolatedWorkspace");
const { detectWorktreeConflicts, sharedWorktreeConflicts } = await import("../sessions/worktreeConflicts");

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 240)}`}`);
  cond ? pass++ : fail++;
}
const g = (a: string[], cwd: string) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const w = (dir: string, rel: string, c: string) => fs.writeFileSync(path.join(dir, rel), c);
const lines = (...edit: [number, string][]) => {
  const a = Array.from({ length: 12 }, (_, i) => `line${i}`);
  for (const [i, v] of edit) a[i] = v;
  return a.join("\n") + "\n";
};

let n = 0;
function setup(extra?: (src: string) => void) {
  const src = fs.realpathSync(fs.mkdtempSync(path.join(T, "src-")));
  g(["init", "-q", "-b", "main"], src);
  w(src, "a.txt", lines()); w(src, "b.txt", lines());
  extra?.(src);
  g(["add", "-A"], src); g(["commit", "-q", "-m", "i"], src);
  return src;
}
const copy = (src: string, lastActivityAt = 100, attention?: string) => {
  const id = `s${++n}`;
  return { id, title: id, provider: "p", cwd: prepareIsolatedWorkspace(src, id).cwd, workspaceSource: src, lastActivityAt, attention };
};

function snapshot(dir: string): string {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === ".git") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(`${path.relative(dir, p)}=${fs.readFileSync(p).toString("base64")}`);
    }
  };
  walk(dir);
  return `${out.join(";")}|${g(["status", "--porcelain"], dir)}|${g(["count-objects", "-v"], dir)}`;
}
const commit = (dir: string, m: string) => { g(["add", "-A"], dir); g(["commit", "-q", "-m", m], dir); };
const mergeDirs = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("aether-merge-")).sort().join();

async function one(edit: (a: string, b: string) => void, extra?: (src: string) => void) {
  const src = setup(extra);
  const a = copy(src), b = copy(src);
  edit(a.cwd, b.cwd);
  return detectWorktreeConflicts([a, b]);
}

console.log("반영 순서와 줄바꿈");
{
  // 작업 폴더가 CRLF인 설정에서 LF로 다시 쓴 파일
  const crlfOn = (src: string) => g(["config", "core.autocrlf", "true"], src);
  const lf = await one((a, b) => { w(a, "a.txt", lines([1, "A"])); w(b, "a.txt", lines([9, "B"])); }, crlfOn);
  check(lf.length === 1 && !lf[0].conflict, "LF로 쓴 파일이 가짜 충돌을 만들지 않는다", lf);
  const mixed = await one((a, b) => { w(a, "a.txt", lines([1, "A"]).replaceAll("\n", "\r\n")); w(b, "a.txt", lines([1, "B"])); }, crlfOn);
  check(mixed.length === 1 && mixed[0].conflict, "줄바꿈이 달라도 같은 줄 충돌은 잡는다", mixed);
  const empty = await one((a, b) => { w(a, "new.txt", ""); w(b, "new.txt", "x\n"); });
  check(empty.length === 1 && empty[0].conflict, "한쪽이 빈 새 파일도 충돌", empty);

  // A가 반영하고 커밋한 뒤에 B가 갈라졌다. 예보가 실제 반영(A 다음 B)과 같아야 한다.
  const landed = async (editA: string, editB: string) => {
    const src = setup();
    const a = copy(src);
    w(a.cwd, "a.txt", lines([1, "A"]));
    applyIsolatedWorkspace(a.cwd, src);
    commit(src, "A");
    const b = copy(src);
    w(a.cwd, "a.txt", editA); w(b.cwd, "a.txt", editB);
    const r = await detectWorktreeConflicts([a, b]);
    applyIsolatedWorkspace(a.cwd, src);
    commit(src, "A2");
    let refused = false;
    try { applyIsolatedWorkspace(b.cwd, src); } catch { refused = true; }
    return { conflict: r[0]?.conflict, n: r.length, refused };
  };
  const undo = await landed(lines(), lines([1, "B"]));
  check(undo.n === 1 && undo.conflict === true && undo.refused, "반영했던 변경을 되돌린 복사본과 같은 줄은 충돌", undo);
  const again = await landed(lines([1, "A2"]), lines([1, "A"], [9, "B"]));
  check(again.n === 1 && again.conflict === false && !again.refused, "반영한 뒤 이어 고친 줄은 다른 줄 수정과 충돌이 아니다", again);
}

console.log("계산 제한");
{
  const src = setup();
  const a = copy(src), b = copy(src);
  w(a.cwd, "a.txt", lines([1, "A"])); w(b.cwd, "a.txt", lines([1, "B"]));
  const cut = await detectWorktreeConflicts([a, b], 0);
  check(cut.length === 1 && !cut[0].conflict, "시간이 다 되면 겹침으로만 알린다", cut);
  let calls = 0;
  const get = () => { calls++; return [a, b]; };
  const all = await Promise.all([1, 2, 3, 4].map(() => sharedWorktreeConflicts(get)));
  check(calls === 2 && all.every((r) => r[0]?.conflict === true), "겹친 요청은 도는 것 하나와 다음 하나로 모인다", calls);
  await sharedWorktreeConflicts(get);
  check(calls === 3, "끝난 뒤의 요청은 새로 계산한다", calls);
}

console.log("겹침과 충돌");
{
  check((await one((a, b) => { w(a, "a.txt", lines([1, "A"])); w(b, "b.txt", lines([1, "B"])); })).length === 0, "다른 파일 수정은 0건");
  const apart = await one((a, b) => { w(a, "a.txt", lines([1, "A"])); w(b, "a.txt", lines([9, "B"])); });
  check(apart.length === 1 && apart[0].path === "a.txt" && !apart[0].conflict && apart[0].sessions.length === 2, "같은 파일 다른 줄은 겹침", apart);
  const hit = await one((a, b) => { w(a, "a.txt", lines([1, "A"])); w(b, "a.txt", lines([1, "B"])); });
  check(hit.length === 1 && hit[0].conflict, "같은 줄 다른 내용은 충돌", hit);
  const del = await one((a, b) => { fs.rmSync(path.join(a, "a.txt")); w(b, "a.txt", lines([1, "B"])); });
  check(del.length === 1 && del[0].conflict, "한쪽 삭제와 한쪽 수정은 충돌", del);
  const gone = await one((a, b) => { fs.rmSync(path.join(a, "a.txt")); fs.rmSync(path.join(b, "a.txt")); });
  check(gone.length === 1 && !gone[0].conflict, "둘 다 삭제는 충돌이 아니다", gone);
  const same = await one((a, b) => { w(a, "new.txt", "same\n"); w(b, "new.txt", "same\n"); });
  check(same.length === 1 && !same[0].conflict, "같은 내용은 충돌이 아니다", same);
  const added = await one((a, b) => { w(a, "new.txt", "A\n"); w(b, "new.txt", "B\n"); });
  check(added.length === 1 && added[0].conflict, "같은 새 파일 다른 내용은 충돌", added);
  const bin = await one((a, b) => { w(a, "a.txt", "\0A"); w(b, "a.txt", "\0B"); });
  check(bin.length === 1 && bin[0].conflict, "다른 이진 파일은 충돌", bin);
  const committed = await one((a, b) => {
    w(a, "a.txt", lines([1, "A"])); g(["commit", "-qam", "a"], a);
    w(b, "a.txt", lines([1, "B"])); g(["commit", "-qam", "b"], b);
  });
  check(committed.length === 1 && committed[0].conflict, "커밋한 변경도 잡는다", committed);
  const crlf = await one((a, b) => {
    w(a, "c.txt", lines([1, "A"]).replace(/\n/g, "\r\n")); w(b, "c.txt", lines([9, "B"]).replace(/\n/g, "\r\n"));
  }, (src) => { g(["config", "core.autocrlf", "true"], src); w(src, "c.txt", lines()); });
  check(crlf.length === 1 && !crlf[0].conflict, "줄바꿈 변환이 가짜 충돌을 만들지 않는다", crlf);
}

console.log("원 폴더에 반영한 것과 기준 커밋");
{
  const src = setup();
  const a = copy(src);
  w(a.cwd, "a.txt", lines([1, "A"]));
  applyIsolatedWorkspace(a.cwd, src);
  g(["commit", "-qam", "applied"], src);
  const b = copy(src); // a와 기준 커밋이 다르다
  w(b.cwd, "a.txt", lines([1, "B"]));
  check((await detectWorktreeConflicts([a, b])).length === 0, "이미 원 폴더에 들어간 변경은 안 잡는다");
  w(a.cwd, "b.txt", lines([2, "A2"]));
  w(b.cwd, "b.txt", lines([9, "B2"]));
  const r = await detectWorktreeConflicts([a, b]);
  check(r.length === 1 && r[0].path === "b.txt" && !r[0].conflict, "기준 커밋이 다르면 공통 조상으로 합쳐 본다", r);
}

console.log("권장 순서, 건너뛰기, 무변경");
{
  const src = setup();
  const busy = copy(src, 1, "running"), many = copy(src, 2), few = copy(src, 3), late = copy(src, 4);
  for (const [i, c] of [busy, many, few, late].entries()) w(c.cwd, "a.txt", lines([1, `v${i}`]));
  w(many.cwd, "b.txt", "x\n");
  const all = [late, few, many, busy];
  const before = [src, ...all.map((c) => c.cwd)].map(snapshot);
  const temps = mergeDirs();
  const r = await detectWorktreeConflicts(all);
  check(r[0]?.suggestedFirstSessionId === few.id, "일하지 않고, 파일이 적고, 활동이 이른 세션이 먼저", r[0]);
  check([src, ...all.map((c) => c.cwd)].map(snapshot).join("\n") === before.join("\n"), "원 폴더와 복사본, 저장소 객체가 그대로");
  check(mergeDirs() === temps, "임시 폴더가 남지 않는다");
  fs.rmSync(few.cwd, { recursive: true, force: true });
  const after = await detectWorktreeConflicts(all);
  check(after[0]?.sessions.length === 3 && after[0].suggestedFirstSessionId === late.id, "지워진 복사본은 건너뛴다", after[0]);
  check((await detectWorktreeConflicts([many, { ...late, cwd: many.cwd }])).length === 0, "같은 폴더를 쓰는 세션끼리는 복사본 겹침이 아니다");
}

fs.rmSync(T, { recursive: true, force: true });
console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
if (fail > 0) process.exit(1);
