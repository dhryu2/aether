/**
 * 작업 폴더 허용 루트 + 민감 경로 확대 시험. 모델 호출 0, 임시 홈·임시 폴더만 쓴다.
 *   A: resolveWorkFolder(동기·비동기) 경계(루트·하위·밖·`..`·링크·접두어 형제·빈 목록)
 *   B: /api/fs/places·/api/fs/list 의 바로가기·parent·crumbs 경계
 *   C: 홈 보호 폴더 확대, 비밀 파일 패턴 확대
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, extra = "") {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${extra ? " — " + extra : ""}`);
  cond ? pass++ : fail++;
}
const reasonOf = (fn: () => unknown): string | null => {
  try { fn(); return null; } catch (e) { return (e as { reason?: string }).reason ?? "(원인 없음)"; }
};
const reasonOfAsync = async (fn: () => Promise<unknown>): Promise<string | null> => {
  try { await fn(); return null; } catch (e) { return (e as { reason?: string }).reason ?? "(원인 없음)"; }
};

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-roots-")));
const home = path.join(tmp, "home");
const root = path.join(tmp, "alpha");
const sibling = path.join(tmp, "alpha-other"); // 접두어만 같은 형제
const outside = path.join(tmp, "beta");
for (const d of [home, path.join(root, "sub", "deep"), sibling, outside, path.join(home, ".claude"), path.join(home, ".config", "x"), path.join(home, "work")]) fs.mkdirSync(d, { recursive: true });
fs.symlinkSync(outside, path.join(root, "link-out"));
fs.symlinkSync(path.join(root, "sub"), path.join(root, "link-in"));
process.env.HOME = home;
process.env.USERPROFILE = home;

const { config } = await import("../config");
const { resolveWorkFolder, resolveWorkFolderAsync, isUnderAllowedRoots, isSensitivePath } = await import("../sessions/safePath");
const { isSecretPath } = await import("../sessions/secretPaths");
const { fsRouter } = await import("../routes/fs");

// ───────── A ─────────
console.log("\n[A] resolveWorkFolder 허용 루트");
check(reasonOf(() => resolveWorkFolder(outside)) === null && isUnderAllowedRoots(outside), "A 빈 목록이면 제한 없음");
config.allowedRoots.splice(0, config.allowedRoots.length, root);
try {
  const cases: [string, string, string | null][] = [
    ["루트 자체", root, null],
    ["하위", path.join(root, "sub", "deep"), null],
    ["밖", outside, "denied"],
    ["`..`로 빠져나가기", path.join(root, "..", "beta"), "denied"],
    ["접두어만 같은 형제", sibling, "denied"],
    ["밖을 가리키는 링크", path.join(root, "link-out"), "denied"],
    ["안을 가리키는 링크", path.join(root, "link-in"), null],
    ["홈(루트 위)", home, "denied"],
  ];
  for (const [name, p, want] of cases) {
    check(reasonOf(() => resolveWorkFolder(p)) === want, `A 동기 ${name}`);
    check((await reasonOfAsync(() => resolveWorkFolderAsync(p))) === want, `A 비동기 ${name}`);
  }
  check(isUnderAllowedRoots(path.join(root, "..foo")) === true, "A `..foo` 이름은 밖으로 오판하지 않는다");

  // ───────── B ─────────
  console.log("\n[B] /api/fs 경계");
  const app = express();
  app.use("/api/fs", fsRouter);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const get = async (p: string) => {
    const r = await fetch(`http://127.0.0.1:${port}/api/fs${p}`);
    return { status: r.status, body: (await r.json()) as any };
  };
  try {
    const places = await get("/places");
    const paths = [...places.body.favorites, ...places.body.devices].map((x: { path: string }) => x.path);
    check(places.status === 200 && paths.includes(root) && paths.every((p: string) => isUnderAllowedRoots(p)), "B places는 허용 루트 안 항목만", JSON.stringify(paths));
    check(!places.body.devices.some((d: { path: string }) => d.path === "/"), "B places에 장치 루트(/) 없음");
    const atRoot = await get(`/list?path=${encodeURIComponent(root)}`);
    check(atRoot.status === 200 && atRoot.body.parent === null, "B 루트에서는 parent가 null");
    check(atRoot.body.crumbs[0]?.path === root, "B crumbs는 허용 루트에서 시작");
    check(!atRoot.body.entries.some((e: { name: string }) => e.name === "link-out"), "B 밖을 가리키는 링크는 목록에서 빠진다");
    const sub = await get(`/list?path=${encodeURIComponent(path.join(root, "sub"))}`);
    check(sub.status === 200 && sub.body.parent === root, "B 하위의 parent는 루트");
    const out = await get(`/list?path=${encodeURIComponent(outside)}`);
    check(out.status === 403, "B 밖 목록은 403", String(out.status));
  } finally {
    server.close();
  }
} finally {
  config.allowedRoots.splice(0, config.allowedRoots.length);
}

// ───────── C ─────────
console.log("\n[C] 민감 경로 확대");
for (const n of [".claude", ".codex", ".grok", ".gemini", ".aether", ".config", ".gcloud", ".terraform.d", ".password-store", ".1password", ".cursor"]) {
  check(isSensitivePath(path.join(fs.realpathSync(home), n, "x")), `C 홈 ${n} 보호`);
}
check(!isSensitivePath(path.join(fs.realpathSync(home), "work")), "C 홈 work는 보호 아님");
check(reasonOf(() => resolveWorkFolder(path.join(home, ".claude"))) === "denied", "C .claude 폴더 선택 denied");
{
  // 이미 있는 세션을 다시 열 때는 처음 보호 목록만 본다(목록 확대 전 세션이 손상으로 바뀌지 않게)
  fs.mkdirSync(path.join(home, ".claude", "proj"), { recursive: true });
  check(reasonOf(() => resolveWorkFolder(path.join(home, ".claude", "proj"), { existing: true })) === null, "C 기존 세션은 .claude 아래도 다시 열린다");
  fs.mkdirSync(path.join(home, ".ssh", "k"), { recursive: true });
  check(reasonOf(() => resolveWorkFolder(path.join(home, ".ssh", "k"), { existing: true })) === "denied", "C 기존 세션이어도 .ssh는 denied");
  // Aether의 격리 작업 복사본(기본 ~/.aether/worktrees/<이름>)은 보호 폴더가 아니다. 복사본 루트 자체는 보호.
  const copy = path.join(fs.realpathSync(home), ".aether", "worktrees", "copy-1");
  fs.mkdirSync(copy, { recursive: true });
  check(!isSensitivePath(copy) && reasonOf(() => resolveWorkFolder(copy)) === null, "C 격리 작업 복사본은 작업 폴더로 열린다");
  check(reasonOf(() => resolveWorkFolder(path.dirname(copy))) === "denied", "C 복사본 루트 자체는 denied");
  // 보호 폴더를 표기 변형과 심볼릭 링크로 가리켜도 막힌다.
  const ssh = path.join(home, ".ssh", "k");
  const variants: [string, string][] = [
    ["/./ 끼움", path.join(home, ".", ".ssh", ".", "k")],
    ["중복 슬래시", `${home}//.ssh//k`],
    ["상위 경유(..)", path.join(home, "work", "..", ".ssh", "k")],
  ];
  if (fs.existsSync(path.join(home, ".SSH"))) variants.push(["대소문자 다른 표기", path.join(home, ".SSH", "k")]); // 대소문자를 무시하는 볼륨에서만
  for (const [name, p] of variants) check(reasonOf(() => resolveWorkFolder(p, { existing: true })) === "denied", `C 보호 폴더 ${name} 표기도 denied`);
  fs.symlinkSync(ssh, path.join(outside, "to-ssh"));
  check(reasonOf(() => resolveWorkFolder(path.join(outside, "to-ssh"), { existing: true })) === "denied", "C 보호 폴더를 가리키는 링크도 denied");
  fs.symlinkSync(path.join(outside, "to-ssh"), path.join(outside, "to-ssh2"));
  check(reasonOf(() => resolveWorkFolder(path.join(outside, "to-ssh2"), { existing: true })) === "denied", "C 링크의 링크도 denied");
}
const secret = [".gitconfig", "a/.git-credentials", "x/oauth_creds.json", ".yarnrc.yml", ".pypirc", ".vault-token", ".rclone.conf", ".my.cnf", ".zsh_history", ".bash_history", "secrets.yaml", "config/secret.json", "a.kdbx", "k.ppk", "data/aether.sqlite", "aether.sqlite-wal", "id_ed25519_sk.pub", "C:\\u\\.gitconfig"];
for (const p of secret) check(isSecretPath(p), `C 비밀 일치 ${p}`);
for (const p of ["gitconfig.md", "my-secrets.yaml.md", "secrets.md", "aether.sqlite.md", "history.txt", "notes.kdbx.md"]) check(!isSecretPath(p), `C 비밀 불일치 ${p}`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} 통과 / ${fail} 실패`);
process.exit(fail ? 1 : 0);
