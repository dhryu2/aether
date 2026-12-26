/**
 * 사용자 말 직전의 작업 폴더 상태를 찍어 두고, 되돌릴 때 그 상태로 복원한다.
 * 파일과 git 상태만 보므로 누가(승인한 편집, 자동 승인 편집, 셸 명령) 바꿨는지와 provider를 가리지 않는다.
 *
 * 저장 방식: 커밋과 같은 파일은 커밋 번호만 적고, 커밋과 다른 파일(수정·추적 안 한 새 파일)만 내용을 세션 폴더의
 * `snapshots/`에 복사한다. 사용자 저장소의 `.git`은 읽기만 하고 객체도 참조도 만들지 않는다.
 * 비밀 파일, 링크, 큰 파일, `.gitignore` 대상은 찍지 않고 복원할 때도 건드리지 않는다.
 * shortcut: 커밋과 같은 파일은 git이 체크아웃하는 내용으로 되돌린다. 줄바꿈 설정과 다르게 저장된 파일은 줄바꿈이 달라질 수 있다. 그런 저장소에서 문제가 되면 그 파일도 복사한다.
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config";
import { reportError } from "../observability/report";
import { applyRestore, type CheckpointNote, type SkipReason } from "./rewind";
import { guardedGitBytes, guardedGitRunner } from "./isolatedWorkspace";
import { isHomeFolder } from "./projectGit";
import { isSecretPath } from "./secretPaths";
import { canonPath } from "./workspaceFiles";

export const MAX_TURN_SNAPSHOTS = 30;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** 한 번에 새로 복사하는 내용의 합계 상한. 넘는 파일은 되돌릴 수 없는 파일로 적는다. */
const MAX_NEW_BYTES = 200 * 1024 * 1024;
/** 커밋과 다른 파일이 이보다 많으면 찍지 않는다(생성물을 무시하지 않는 폴더 등). */
const MAX_CHANGED_FILES = 5_000;
/** 말을 보내기 전에 기다리게 하므로 git 한 번에 이만큼만 기다린다. */
const GIT_TIMEOUT_MS = 5_000;

type Entry =
  | { hash: string; mode: number; sig: string }
  /** 찍을 때 없던 파일(커밋에는 있으나 지워진 상태). */
  | { absent: true }
  | { skip: SkipReason; sig: string };

type Manifest = {
  v: 1;
  /** 찍기 시작한 시각(ms). */
  at: number;
  /** 저장소 맨 위에서 작업 폴더까지의 경로. 맨 위면 빈 글자. */
  prefix: string;
  /** 첫 커밋 전이면 null. */
  head: string | null;
  /** 찍을 때의 브랜치. 브랜치가 아니면 "HEAD". 옛 기록에는 없다. */
  branch?: string;
  /** 찍을 때 같은 폴더에서 다른 세션이 일하고 있었다. */
  shared?: true;
  /** 커밋과 다른 파일(작업 폴더 기준 상대 경로). */
  files: Record<string, Entry>;
  /** 찍을 때 무시하던 파일과 폴더(폴더는 `/`로 끝난다). 나중에 무시 규칙이 바뀌어 새 파일처럼 보여도 지우지 않는다. */
  ignored: string[];
};

/** read는 쓸 내용을 그때 읽는다. 바뀐 파일이 많아도 한꺼번에 메모리에 올리지 않는다. */
type SnapshotNote = CheckpointNote & { read?: () => Promise<Buffer>; /** 계획할 때의 파일 표식. 없었으면 undefined. */ seen?: string };

export type SnapshotPlan = {
  /** 되돌리지 않는 이유. 있으면 나머지 칸은 비어 있다. */
  sharedCwd?: true;
  /** 계획의 지문. 확인창에 보여 준 계획과 실행할 계획이 같은지 견준다. 되돌리지 않으면 빈 글자. */
  key: string;
  /** 찍은 뒤로 브랜치가 바뀌었다. */
  branchChanged?: { from: string; to: string };
  restore: SnapshotNote[];
  removes: string[];
  skipped: { path: string; reason: SkipReason }[];
  /** 작업 폴더 안의 이 경로를 스냅샷이 맡는가. 무시된 파일과 비밀 파일은 아니다. */
  covers: (rel: string) => boolean;
};

const dirOf = (id: string) => path.join(config.dataDir, id, "snapshots");
const manifestOf = (id: string, seq: number) => path.join(dirOf(id), `${seq}.json`);
const blobOf = (id: string, hash: string) => path.join(dirOf(id), "blobs", hash);

type Run = Awaited<ReturnType<typeof guardedGitRunner>>;

/** 파일이 그대로인지 가리는 표식. 내용을 쓰면 ctime이 반드시 바뀐다. */
const sigOf = (s: fs.BigIntStats) => `${s.dev}:${s.ino}:${s.size}:${s.mode}:${s.mtimeNs}:${s.ctimeNs}`;
/** 없으면 undefined. 상위 폴더가 파일로 바뀐 자리(ENOTDIR)도 없는 것이다. */
function lstat(file: string): fs.BigIntStats | undefined {
  try {
    return fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return undefined;
    throw error;
  }
}

/** git 저장소 안인가. git을 띄우지 않고 위로 올라가며 본다. */
function insideGit(cwd: string): boolean {
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, ".git"))) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

/** 이 폴더에서 스냅샷을 찍는가. 홈 폴더 전체를 훑지는 않는다. */
export function canSnapshot(cwd: string): boolean {
  try {
    return insideGit(cwd) && !isHomeFolder(cwd);
  } catch {
    return false;
  }
}

const branchOf = async (run: Run) => (await run(["branch", "--show-current"], { timeout: GIT_TIMEOUT_MS })).trim() || "HEAD";

const list = (out: string) => out.split("\0").filter(Boolean);

/** 작업 폴더에서 커밋(head)과 다르거나 커밋에 없는 경로. 무시된 파일은 들지 않는다. 색인 파일도 고쳐 쓰지 않는다. */
async function changedPaths(run: Run, head: string | null): Promise<Set<string>> {
  const others = run(["--no-optional-locks", "ls-files", "-z", "--others", "--exclude-standard"], { timeout: GIT_TIMEOUT_MS });
  const tracked = head
    ? run(["--no-optional-locks", "diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--relative", "--ignore-submodules=dirty", head, "--", "."], { timeout: GIT_TIMEOUT_MS })
    : run(["--no-optional-locks", "ls-files", "-z", "--cached"], { timeout: GIT_TIMEOUT_MS });
  return new Set([...list(await tracked), ...list(await others)]);
}

/** 지금 무시되는 경로. 통째로 무시되는 폴더는 안을 훑지 않고 폴더 하나로 적는다. */
async function ignoredPaths(run: Run): Promise<string[]> {
  const found = list(await run(["--no-optional-locks", "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], { timeout: GIT_TIMEOUT_MS }));
  // git은 무시 파일만 든 일반 폴더도 폴더로 적고 그 안의 파일을 따로 또 적는다. 그런 폴더에 생긴 새 파일은 무시 대상이 아니다.
  const parents = new Set(found.flatMap((p) => p.split("/").slice(0, p.endsWith("/") ? -2 : -1).map((_, i, segs) => `${segs.slice(0, i + 1).join("/")}/`)));
  return found.filter((p) => !parents.has(p));
}

function readManifest(id: string, seq: number): Manifest | null {
  try {
    const m = JSON.parse(fs.readFileSync(manifestOf(id, seq), "utf8")) as Manifest;
    return m?.v === 1 && typeof m.at === "number" && typeof m.prefix === "string" && !!m.files && typeof m.files === "object" && Array.isArray(m.ignored) ? m : null;
  } catch {
    return null; // 없거나 깨졌으면 스냅샷이 없는 것으로 본다
  }
}

const snapshotSeqs = (id: string): number[] => {
  try {
    return fs.readdirSync(dirOf(id)).map((n) => /^(\d+)\.json$/.exec(n)?.[1]).filter((n) => n !== undefined).map(Number).sort((a, b) => a - b);
  } catch {
    return [];
  }
};

export type TakenSnapshot = { manifest: Manifest };

/**
 * 지금 상태를 찍는다. 순번은 아직 모르므로 saveSnapshot이 붙인다.
 * git 저장소가 아니거나 바뀐 파일이 너무 많으면 null이다. git이 실패하거나 시간을 넘기면 던진다.
 */
export async function takeSnapshot(id: string, cwd: string, opts: { shared?: boolean } = {}): Promise<TakenSnapshot | null> {
  if (!canSnapshot(cwd)) return null;
  const at = Date.now();
  const base = fs.realpathSync.native(cwd);
  const run = await guardedGitRunner(base);
  const head = await run(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { timeout: GIT_TIMEOUT_MS }).then((v) => v.trim(), (e: { code?: unknown }) => {
    if (e.code === 1) return null; // 첫 커밋 전
    throw e;
  });
  const prefix = (await run(["rev-parse", "--show-prefix"], { timeout: GIT_TIMEOUT_MS })).replace(/\r?\n$/, "");
  const [changed, ignored, branch] = await Promise.all([changedPaths(run, head), ignoredPaths(run), branchOf(run)]);
  if (changed.size > MAX_CHANGED_FILES) return null;
  // 세션 폴더가 지워졌으면 여기서 실패한다. 위 폴더까지 만들면 지운 세션이 되살아난다.
  for (const dir of [dirOf(id), path.join(dirOf(id), "blobs")]) {
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const last = snapshotSeqs(id).pop();
  const prev = last === undefined ? {} : (readManifest(id, last)?.files ?? {});
  const files: Manifest["files"] = Object.create(null) as Manifest["files"];
  let room = MAX_NEW_BYTES;
  for (const rel of changed) {
    const file = path.join(base, rel);
    const s = lstat(file);
    if (!s) { files[rel] = { absent: true }; continue; }
    const sig = sigOf(s);
    const skip = (reason: SkipReason) => { files[rel] = { skip: reason, sig }; };
    if (isSecretPath(rel)) { skip("secret"); continue; }
    if (!s.isFile()) { skip("outside"); continue; } // 링크, 안에 든 다른 저장소
    const known = prev[rel];
    if (known && "hash" in known && known.sig === sig) { files[rel] = known; continue; }
    if (s.size > BigInt(MAX_FILE_BYTES) || Number(s.size) > room) { skip("truncated"); continue; }
    try {
      const data = await fs.promises.readFile(file);
      const hash = createHash("sha256").update(data).digest("hex");
      const blob = blobOf(id, hash);
      if (!fs.existsSync(blob)) {
        const tmp = `${blob}.${randomUUID()}.tmp`;
        await fs.promises.writeFile(tmp, data, { mode: 0o600 });
        fs.renameSync(tmp, blob);
        room -= data.length;
      }
      files[rel] = { hash, mode: Number(s.mode) & 0o777, sig };
    } catch (error) {
      if (!fs.existsSync(dirOf(id))) throw error; // 찍는 사이 세션이 지워졌다
      skip("unknown");
    }
  }
  return { manifest: { v: 1, at, prefix, head, branch, ...(opts.shared ? { shared: true as const } : {}), files, ignored } };
}

/** 찍어 둔 상태를 사용자 말의 순번에 붙인다. 최근 30개만 남기고, 아무 데서도 쓰지 않는 내용을 지운다. */
export function saveSnapshot(id: string, seq: number, taken: TakenSnapshot): void {
  const file = manifestOf(id, seq);
  const tmp = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(taken.manifest), { mode: 0o600 });
  fs.renameSync(tmp, file);
  const seqs = snapshotSeqs(id);
  if (seqs.length <= MAX_TURN_SNAPSHOTS) return;
  for (const old of seqs.slice(0, -MAX_TURN_SNAPSHOTS)) fs.rmSync(manifestOf(id, old), { force: true });
  const kept = seqs.slice(-MAX_TURN_SNAPSHOTS).map((n) => readManifest(id, n));
  if (kept.some((m) => !m)) return; // 못 읽은 기록이 쓰는 내용일 수 있어 지우지 않는다
  const used = new Set(kept.flatMap((m) => Object.values(m!.files).flatMap((e) => ("hash" in e ? [e.hash] : []))));
  for (const name of fs.readdirSync(path.join(dirOf(id), "blobs"))) if (!used.has(name)) fs.rmSync(blobOf(id, name), { force: true });
}

/** 같은 폴더의 다른 세션이 until까지 일하고 지워진다. 그 기록이 사라져도 그 작업을 덮지 않게 그전에 찍은 스냅샷에 표시한다. */
export function markShared(id: string, until: number): void {
  for (const seq of snapshotSeqs(id)) {
    const manifest = readManifest(id, seq);
    if (manifest && !manifest.shared && manifest.at < until) saveSnapshot(id, seq, { manifest: { ...manifest, shared: true } });
  }
}

/** 세션의 스냅샷을 모두 지운다. */
export function dropSnapshots(id: string): void {
  fs.rmSync(dirOf(id), { recursive: true, force: true });
}

/** 커밋에 든 파일들의 종류와 객체 번호(작업 폴더 기준 상대 경로). */
async function headTree(run: Run, m: Manifest): Promise<Map<string, { mode: string; oid: string }>> {
  const out = new Map<string, { mode: string; oid: string }>();
  if (!m.head) return out;
  for (const line of list(await run(["ls-tree", "-r", "-z", "--full-tree", m.head, ...(m.prefix ? ["--", m.prefix] : [])], { maxBuffer: 128 * 1024 * 1024 }))) {
    const match = /^(\d+) \w+ ([0-9a-f]+)\t(.*)$/s.exec(line);
    if (match) out.set(match[3].slice(m.prefix.length), { mode: match[1], oid: match[2] });
  }
  return out;
}

/** 커밋에 든 내용을 체크아웃할 때의 모양으로 읽는다. 저장소가 정한 변환 필터(암호화 등)는 막아 두었으므로, 그런 파일은 잘못된 내용을 쓰지 않게 던진다. */
function committedReader(run: Run, bytes: Awaited<ReturnType<typeof guardedGitBytes>>, m: Manifest): (rel: string) => Promise<Buffer> {
  return async (rel) => {
    const filter = list(await run(["check-attr", "-z", "filter", "--", rel]))[2];
    if (filter && filter !== "unspecified" && filter !== "unset") {
      const smudge = await run(["config", "--get", `filter.${filter}.smudge`]).then((v) => v.trim(), () => undefined);
      if (smudge === "") throw new Error("blocked filter");
    }
    return bytes(["cat-file", "--filters", `${m.head}:${m.prefix}${rel}`]);
  };
}

/** 찍을 때 무시하던 파일이거나 무시하던 폴더 안의 파일인가. */
const ignoredBy = (ignored: ReadonlySet<string>, rel: string) => ignored.has(rel) || rel.split("/").some((_, i, segs) => i > 0 && ignored.has(`${segs.slice(0, i).join("/")}/`));

/**
 * 스냅샷으로 되돌리려면 무엇을 쓰고 지워야 하는지 정한다. 아무것도 바꾸지 않는다. 그 순번의 스냅샷이 없거나 읽지 못하면 null이다.
 * sharedSince는 "이 시각 뒤로 같은 폴더에서 다른 세션이 일했는가"를 답한다. 그랬으면 되돌리지 않는다(남의 작업을 덮는다).
 */
export async function planSnapshot(id: string, cwd: string, seq: number, sharedSince: (at: number) => boolean): Promise<SnapshotPlan | null> {
  const m = readManifest(id, seq);
  if (!m || !canSnapshot(cwd)) return null;
  const none = { key: "", restore: [], removes: [], skipped: [], covers: () => false };
  if (m.shared || sharedSince(m.at)) return { sharedCwd: true, ...none };
  const base = fs.realpathSync.native(cwd);
  const run = await guardedGitRunner(base);
  const tree = await headTree(run, m);
  const now = await changedPaths(run, m.head);
  const branch = await branchOf(run);
  const visible = new Set(list(await run(["ls-files", "-z", "--cached", "--others", "--exclude-standard"])));
  const bytes = await guardedGitBytes(base);
  const writes: SnapshotNote[] = [];
  const deletes: SnapshotNote[] = [];
  const skipped: SnapshotPlan["skipped"] = [];
  const note = (rel: string, extra: Partial<SnapshotNote>): SnapshotNote => ({ seq, path: rel, before: null, isCreate: false, ok: true, wholeFile: true, ...extra });
  const committedBytes = committedReader(run, bytes, m);
  const ignored = new Set(m.ignored);
  const wasIgnored = (rel: string) => ignoredBy(ignored, rel);
  /** 대소문자만 다른 옛 이름. 대소문자를 가리지 않는 디스크에서는 두 이름이 같은 파일이라 지우면 원래 파일이 사라진다. */
  const fold = (rel: string) => rel.normalize("NFC").toLowerCase();
  let existed: Map<string, string> | undefined;
  const renamedFrom = (rel: string) => {
    existed ??= new Map([...tree.keys(), ...Object.keys(m.files)].map((p) => [fold(p), p]));
    const old = existed.get(fold(rel));
    if (old === undefined || old === rel) return false;
    const [a, b] = [lstat(path.join(base, old)), lstat(path.join(base, rel))];
    return !!a && !!b && a.dev === b.dev && a.ino === b.ino;
  };
  const hashes = new Set(Object.values(m.files).flatMap((e) => ("hash" in e ? [e.hash] : [])));
  let oids: Set<string> | undefined;

  for (const rel of new Set([...now, ...Object.keys(m.files)])) {
    const s = lstat(path.join(base, rel));
    const was = Object.hasOwn(m.files, rel) ? m.files[rel] : undefined;
    if (was && "skip" in was) {
      if (!s || sigOf(s) !== was.sig) skipped.push({ path: rel, reason: was.skip });
      continue;
    }
    const committed = was ? undefined : tree.get(rel);
    const had = committed !== undefined || (was !== undefined && "hash" in was);
    if (!had && !s) continue;
    if (isSecretPath(rel)) { skipped.push({ path: rel, reason: "secret" }); continue; }
    if ((s && !s.isFile()) || (committed && !committed.mode.startsWith("100"))) {
      // 파일 자리에 폴더가 들어섰으면 그 안의 새 파일을 먼저 지운 뒤 쓴다. 링크와 다른 저장소는 건드리지 않는다.
      if (!s?.isDirectory() || !had || (committed && !committed.mode.startsWith("100"))) { skipped.push({ path: rel, reason: "outside" }); continue; }
    }
    if (was && "hash" in was && s && sigOf(s) === was.sig) continue;
    // 그 뒤로 무시 대상이 된 파일에는 커밋된 적 없는 값이 들어 있을 수 있다.
    if (s?.isFile() && !visible.has(rel)) { skipped.push({ path: rel, reason: "unknown" }); continue; }
    if (was && "hash" in was) {
      const same = s?.isFile() && (Number(s.mode) & 0o777) === was.mode && createHash("sha256").update(await fs.promises.readFile(path.join(base, rel))).digest("hex") === was.hash;
      if (!same) writes.push(note(rel, { mode: was.mode, read: () => fs.promises.readFile(blobOf(id, was.hash)) }));
      continue;
    }
    if (committed) {
      const mode = committed.mode === "100755" ? 0o755 : 0o644;
      // 있던 파일이면 지금 권한에서 실행 비트만 커밋에 맞춘다. git처럼 읽을 수 있는 자리에만 실행을 켠다.
      const current = s?.isFile() ? Number(s.mode) & 0o777 : undefined;
      writes.push(note(rel, { mode: current === undefined ? mode : committed.mode === "100755" ? current | ((current & 0o444) >> 2) : current & ~0o111, read: () => committedBytes(rel) }));
      continue;
    }
    // 여기부터는 찍은 뒤에 보이기 시작한 파일이다. 찍기 전부터 있던 파일(무시하던 파일이 .gitignore가 바뀌어 보이거나, 다른 곳에서 옮겨 온 것)은
    //   같은 내용이 스냅샷에 있을 때만 지운다. 아니면 지운 뒤에 되찾을 수 없다.
    if (wasIgnored(rel) || renamedFrom(rel)) { skipped.push({ path: rel, reason: "unknown" }); continue; }
    if (s && Number(s.birthtimeMs) < m.at) {
      const file = path.join(base, rel);
      const saved = hashes.has(createHash("sha256").update(await fs.promises.readFile(file)).digest("hex"));
      oids ??= new Set([...tree.values()].map((t) => t.oid));
      if (!saved && !oids.has((await run(["hash-object", "--", file])).trim())) { skipped.push({ path: rel, reason: "unknown" }); continue; }
    }
    deletes.push(note(rel, { isCreate: true, pruneSince: m.at }));
  }
  const byPath = (a: { path: string }, b: { path: string }) => a.path.localeCompare(b.path);
  deletes.sort(byPath);
  // 내용을 읽을 때 줄바꿈과 필터 규칙을 .gitattributes에서 찾으므로 그것부터 되돌린다.
  const attrs = (n: { path: string }) => (path.basename(n.path) === ".gitattributes" ? 0 : 1);
  writes.sort((a, b) => attrs(a) - attrs(b) || byPath(a, b));
  skipped.sort(byPath);
  for (const n of [...writes, ...deletes]) {
    const s = lstat(path.join(base, n.path));
    n.seen = s && sigOf(s);
  }
  const planned = new Set([...writes, ...deletes].map((n) => n.path));
  const branchChanged = m.branch !== undefined && m.branch !== branch ? { from: m.branch, to: branch } : undefined;
  return {
    key: createHash("sha256").update(JSON.stringify([branchChanged ?? null, [...deletes, ...writes].map((n) => [n.path, n.isCreate, n.seen ?? null])])).digest("hex"),
    ...(branchChanged ? { branchChanged } : {}),
    // 지우기가 먼저다. 파일이 폴더로 바뀌었던 자리를 비워야 원래 파일을 쓸 수 있다.
    restore: [...deletes, ...writes],
    removes: deletes.map((n) => n.path),
    skipped,
    covers: (rel) => !isSecretPath(rel) && (planned.has(rel) || visible.has(rel) || !lstat(path.join(base, rel))),
  };
}

/** planSnapshot과 같지만 실패하면 기록하고 null을 돌려준다. 그러면 승인 기록으로 되돌린다. */
export async function snapshotPlanOf(...args: Parameters<typeof planSnapshot>): Promise<SnapshotPlan | null> {
  try {
    return await planSnapshot(...args);
  } catch (error) {
    void reportError(error, { component: "session", operation: "session.snapshot.plan", severity: "warning", session_id: args[0] });
    return null;
  }
}

/** 한 턴에서 모으는 변경 파일의 상한. */
const MAX_TURN_CHANGES = 500;
/** 턴 끝 사건이 기록되는 시각과 파일 시각이 조금 어긋나도 받아들이는 여유. */
const TURN_END_SLACK_MS = 2_000;

export type SnapshotChange = {
  /** 작업 폴더 기준 상대 경로. */
  path: string;
  /** 비밀 파일. 내용은 읽지 않는다. */
  secret?: true;
  isCreate?: true;
  isDelete?: true;
  /** 턴 앞뒤의 내용. 파일이 없었으면 null, 읽을 수 없으면 던진다. */
  before: () => Promise<Buffer | null>;
  after: () => Promise<Buffer | null>;
};
export type SnapshotTurn = {
  /** 턴을 연 사용자 말의 순번. */
  seq: number;
  /** 다음 사용자 말의 순번. 마지막 턴이면 없다. */
  nextSeq?: number;
  /** 턴이 끝난 시각(ms). */
  endAt: number;
};
export type SnapshotTurnChanges = { shared: true } | { shared?: undefined; changes: SnapshotChange[]; truncated: boolean };

type FileState = { read: () => Promise<Buffer>; hash?: string; oid?: string; sig?: string } | { skip: SkipReason; sig: string } | null;

/**
 * 한 턴 동안 바뀐 파일. 턴 직전 스냅샷과 턴 직후 상태(다음 말의 스냅샷, 마지막 턴이면 지금 폴더)를 견준다.
 * 셸 명령이 바꾼 파일도 나온다. 스냅샷이 없어 견줄 수 없으면 null, 같은 폴더에서 다른 세션이 함께 일했으면 shared다.
 * 턴이 끝난 뒤에 고친 파일은 파일 시각으로 걸러 낸다.
 * shortcut: 지운 파일에는 시각이 남지 않아, 턴이 끝나고 다음 말 전에 사람이 지운 파일도 이 턴의 변경으로 나온다. 문제가 되면 턴이 끝날 때도 스냅샷을 찍는다.
 * only를 주면 그 경로 하나만 본다.
 */
export async function snapshotTurnChanges(id: string, cwd: string, turn: SnapshotTurn, sharedDuring: (from: number, to: number) => boolean, only?: string): Promise<SnapshotTurnChanges | null> {
  const m = readManifest(id, turn.seq);
  if (!m || !canSnapshot(cwd)) return null;
  const laterSeq = snapshotSeqs(id).find((s) => s > turn.seq);
  // 다음 말이 있는데 그 말의 스냅샷이 없으면 이 턴이 끝난 상태를 알 수 없다.
  if (turn.nextSeq !== undefined && (laterSeq === undefined || laterSeq > turn.nextSeq)) return null;
  const next = laterSeq === undefined ? undefined : readManifest(id, laterSeq);
  if (next === null || (next && next.prefix !== m.prefix)) return null;
  const until = turn.endAt + TURN_END_SLACK_MS;
  if (m.shared || sharedDuring(m.at, until)) return { shared: true };
  if (only !== undefined && next && next.head === m.head && !Object.hasOwn(m.files, only) && !Object.hasOwn(next.files, only)) return { changes: [], truncated: false };

  const base = fs.realpathSync.native(cwd);
  const run = await guardedGitRunner(base);
  const bytes = await guardedGitBytes(base);
  const trees = new Map<string | null, ReturnType<typeof headTree>>();
  const treeOf = (x: Manifest) => {
    if (!trees.has(x.head)) trees.set(x.head, headTree(run, x));
    return trees.get(x.head)!;
  };
  const committedNames = async (x: Manifest) => {
    if (x.head === m.head) return [];
    if (!m.head) return [...(await treeOf(x)).keys()];
    if (!x.head) return [...(await treeOf(m)).keys()];
    return list(await run(["--no-optional-locks", "diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--relative", m.head, x.head, "--", "."], { timeout: GIT_TIMEOUT_MS }));
  };
  const stateIn = async (x: Manifest, rel: string): Promise<FileState> => {
    const e = Object.hasOwn(x.files, rel) ? x.files[rel] : undefined;
    if (e) return "absent" in e ? null : "skip" in e ? e : { hash: e.hash, sig: e.sig, read: () => fs.promises.readFile(blobOf(id, e.hash)) };
    const c = (await treeOf(x)).get(rel);
    if (!c) return null;
    return c.mode.startsWith("100") ? { oid: c.oid, read: () => committedReader(run, bytes, x)(rel) } : { skip: "outside", sig: c.oid };
  };
  const stateNow = (rel: string): FileState => {
    const file = path.join(base, rel);
    const s = lstat(file);
    if (!s) return null;
    const sig = sigOf(s);
    if (isSecretPath(rel)) return { skip: "secret", sig };
    if (!s.isFile()) return { skip: "outside", sig };
    if (s.size > BigInt(MAX_FILE_BYTES)) return { skip: "truncated", sig };
    return { sig, read: () => fs.promises.readFile(file) };
  };
  const hashOf = async (s: Exclude<FileState, { skip: SkipReason } | null>) => s.hash ?? createHash("sha256").update(await s.read()).digest("hex");
  let commitAt: Promise<number> | undefined;
  /** 턴이 끝나기 전에 바뀐 것인가. 파일 시각을 먼저 보고, 커밋에만 남은 상태면 커밋 시각을 본다. */
  const inTurn = async (rel: string, after: FileState): Promise<boolean> => {
    if (after === null) return true;
    const known = "sig" in after && after.sig?.includes(":") ? after.sig : undefined;
    if (known) return changedAtMs(known) <= until;
    const s = lstat(path.join(base, rel));
    if (s && Number(s.ctimeMs) <= until) return true;
    commitAt ??= run(["log", "-1", "--format=%ct", next!.head!]).then((v) => Number(v.trim()) * 1000);
    const at = await commitAt;
    return at >= m.at - 1000 && at <= until; // 커밋 시각은 초 단위로 잘린다
  };

  const names = new Set([...Object.keys(m.files), ...(next ? [...Object.keys(next.files), ...(await committedNames(next))] : await changedPaths(run, m.head))]);
  const ignored = new Set(m.ignored);
  const changes: SnapshotChange[] = [];
  let truncated = false;
  for (const rel of only === undefined ? [...names].sort((a, b) => a.localeCompare(b)) : names.has(only) ? [only] : []) {
    const secret = isSecretPath(rel);
    const before = await stateIn(m, rel);
    const after = next ? await stateIn(next, rel) : stateNow(rel);
    if (before === null && (after === null || ignoredBy(ignored, rel))) continue;
    const skipped = (s: FileState) => (s && "skip" in s ? s : undefined);
    const [a, b] = [skipped(before), skipped(after)];
    if (!secret && (a?.skip === "outside" || b?.skip === "outside")) continue; // 링크와 다른 저장소는 내용을 견줄 수 없다
    if (a && b && a.sig === b.sig) continue;
    if (!secret && !a && !b && before && after) {
      try {
        const [x, y] = [before as Exclude<FileState, { skip: SkipReason } | null>, after as Exclude<FileState, { skip: SkipReason } | null>];
        if (x.oid && y.oid ? x.oid === y.oid : (await hashOf(x)) === (await hashOf(y))) continue;
      } catch {
        continue; // 내용을 읽지 못하면 바뀌었다고 말하지 않는다
      }
    }
    if (!(await inTurn(rel, after))) continue;
    if (changes.length >= MAX_TURN_CHANGES) { truncated = true; break; }
    const reader = (s: FileState) => async () => {
      if (s === null) return null;
      if (secret || "skip" in s) throw new Error("unreadable");
      return s.read();
    };
    changes.push({ path: rel, ...(secret ? { secret: true as const } : {}), ...(before === null ? { isCreate: true as const } : {}), ...(after === null ? { isDelete: true as const } : {}), before: reader(before), after: reader(after) });
  }
  return { changes, truncated };
}

/** 파일 표식(sigOf)에 적힌 ctime(ms). 내용을 쓰면 반드시 바뀌는 시각이다. */
const changedAtMs = (sig: string) => Number(BigInt(sig.slice(sig.lastIndexOf(":") + 1)) / 1_000_000n);

/** 스냅샷이 하나라도 있는 세션인가. */
export const hasSnapshots = (id: string): boolean => snapshotSeqs(id).length > 0;

export type SnapshotResult = { restored: string[]; skipped: SnapshotPlan["skipped"]; covers: SnapshotPlan["covers"] };

/** 계획대로 되돌린다. 경로 검사와 원자적 쓰기는 승인 기록 복원과 같은 함수가 한다. */
export async function restoreSnapshot(cwd: string, plan: SnapshotPlan): Promise<SnapshotResult> {
  const restored: string[] = [];
  const skipped = [...plan.skipped];
  const base = fs.realpathSync.native(cwd);
  for (const { read, seen, ...rest } of plan.restore) {
    let data: Buffer | undefined;
    try {
      data = read && (await read());
    } catch {
      skipped.push({ path: rest.path, reason: "unknown" });
      continue;
    }
    // 계획한 뒤에 누가 바꾼 파일은 덮지 않는다. 여기부터 쓰기까지는 끊기지 않는다.
    const now = lstat(path.join(base, rest.path));
    if (now && sigOf(now) !== seen) {
      skipped.push({ path: rest.path, reason: "unknown" });
      continue;
    }
    const r = applyRestore(cwd, [{ ...rest, data }]);
    restored.push(...r.restored);
    skipped.push(...r.failed);
  }
  return { restored, skipped, covers: plan.covers };
}

/** 두 작업 폴더가 같거나 한쪽이 다른 쪽을 품는가. */
export function foldersOverlap(a: string, b: string): boolean {
  const inside = (rel: string) => rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  const [x, y] = [canonPath(a), canonPath(b)];
  return inside(path.relative(x, y)) || inside(path.relative(y, x));
}
