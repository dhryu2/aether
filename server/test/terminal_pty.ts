/**
 * 터미널 실행부 시험 — 실제 PTY(가짜 TUI)와 화면 거울. 모델 호출 0.
 * 앞부분은 PTY 실행부(spawn·env·종료 사다리·자손 정리), 뒷부분은 화면 거울과 흐름 제어다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.AETHER_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "aether-terminal-pty-"));

const { createPtyHost, environHasToken, sweepOrphans } = await import("../sessions/terminal/ptyHost");
const { TerminalRun, TERMINAL_LIMITS } = await import("../sessions/terminal/terminalRun");
type PtyHost = ReturnType<typeof createPtyHost>;
type PtyHostEvent = Parameters<Parameters<PtyHost["onEvent"]>[0]>[0];
type PtyHostRequest = Parameters<PtyHost["send"]>[0];
type ProcInfo = Parameters<typeof sweepOrphans>[2] extends infer P ? (P extends { list(): Promise<(infer I)[]> } ? I : never) : never;
const xh = (await import("@xterm/headless")) as any;
const Terminal = (xh.default ?? xh).Terminal;

const FAKE = path.join(import.meta.dirname, "fixtures", "fake-tui.mjs");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  cond ? pass++ : fail++;
}
async function waitFor(cond: () => boolean, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(20);
  }
  return cond();
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// ---------- 실제 PTY ----------
const liveIds: { host: PtyHost; id: string; exited: () => boolean }[] = [];
function realRun(host: PtyHost, id: string, args: string[], env: NodeJS.ProcessEnv = { PATH: process.env.PATH }) {
  const events: PtyHostEvent[] = [];
  host.onEvent((e) => e.id === id && events.push(e));
  host.send({ op: "spawn", id, file: process.execPath, args: [FAKE, ...args], cwd: os.tmpdir(), env, cols: 100, rows: 30 });
  const out = () => events.filter((e) => e.ev === "data").map((e) => (e as { data: string }).data).join("");
  const spawned = () => events.find((e) => e.ev === "spawned") as Extract<PtyHostEvent, { ev: "spawned" }> | undefined;
  const exited = () => events.find((e) => e.ev === "exit") as Extract<PtyHostEvent, { ev: "exit" }> | undefined;
  liveIds.push({ host, id, exited: () => !!exited() });
  return { events, out, spawned, exited };
}

console.log("[PTY 실행부]");
const host = createPtyHost();
try {
  // spawn
  const a = realRun(host, "p1", ["echo"]);
  await waitFor(() => a.out().includes("fake-tui ready"));
  const sp = a.spawned();
  check(!!sp && sp.pid > 0 && sp.token.length > 8 && a.out().includes("fake-tui ready"), "spawn: spawned(pid, token)와 시작 인사 출력");
  host.send({ op: "write", id: "p1", data: "hi" });
  check(await waitFor(() => a.out().includes("hi")), "입력이 TUI에 닿고 되울린다");
  host.send({ op: "kill", id: "p1", mode: "user" });
  await waitFor(() => !!a.exited());

  // env
  process.env.AETHER_TEST_MARKER = "must-not-leak";
  const e1 = realRun(host, "p2", ["env"], { PATH: process.env.PATH, FOO: "bar", GONE: undefined });
  await waitFor(() => /\{.*\}/.test(a.out() + e1.out()) && /\}/.test(e1.out()));
  const envObj = JSON.parse(/\{.*\}/.exec(e1.out())?.[0] ?? "{}");
  check(envObj.FOO === "bar" && envObj.TERM === "xterm-256color" && envObj.COLORTERM === "truecolor" && !("GONE" in envObj), "env: launch.env 값과 TERM·COLORTERM, undefined 값은 뺀다");
  check(envObj.LANG === "en_US.UTF-8", "env: LANG이 없으면 보충한다");
  check(envObj.AETHER_TEST_MARKER === undefined, "env: 시험 프로세스의 변수가 넘어가지 않는다");
  check(envObj.AETHER_TERMINAL_TOKEN === e1.spawned()?.token && !!envObj.AETHER_TERMINAL_TOKEN, "env: 표지 변수가 자식 env에 있다");
  host.send({ op: "kill", id: "p2", mode: "user" });
  await waitFor(() => !!e1.exited());
  const e2 = realRun(host, "p2b", ["env"], { PATH: process.env.PATH, LANG: "ko_KR.UTF-8" });
  await waitFor(() => /\}/.test(e2.out()));
  check(JSON.parse(/\{.*\}/.exec(e2.out())?.[0] ?? "{}").LANG === "ko_KR.UTF-8", "env: LANG이 있으면 그대로 둔다");
  host.send({ op: "kill", id: "p2b", mode: "user" });
  await waitFor(() => !!e2.exited());
  delete process.env.AETHER_TEST_MARKER;

  // 쉬는 TUI는 HUP으로 바로 끝난다
  const r4 = realRun(host, "p4", ["echo"]);
  await waitFor(() => r4.out().includes("ready"));
  let t0 = Date.now();
  host.send({ op: "kill", id: "p4", mode: "user" });
  await waitFor(() => !!r4.exited());
  check(!!r4.exited() && Date.now() - t0 < 500, "user 종료: 쉬는 TUI는 HUP으로 0.5초 안에 끝난다", Date.now() - t0);

  // HUP 무시 → 약 2초에 TERM, HUP·TERM 무시 → 약 3초에 KILL
  const r5 = realRun(host, "p5a", ["ignore-hup"]);
  await waitFor(() => !!r5.spawned());
  await sleep(300);
  t0 = Date.now();
  host.send({ op: "kill", id: "p5a", mode: "user" });
  await waitFor(() => !!r5.exited(), 6000);
  let dt = Date.now() - t0;
  check(dt >= 1800 && dt < 2800, "user 종료: HUP을 무시하면 약 2초에 TERM으로 끝난다", dt);
  const r5b = realRun(host, "p5b", ["ignore-hup-term"]);
  await waitFor(() => !!r5b.spawned());
  await sleep(300);
  t0 = Date.now();
  host.send({ op: "kill", id: "p5b", mode: "user" });
  await waitFor(() => !!r5b.exited(), 6000);
  dt = Date.now() - t0;
  check(dt >= 2800 && dt < 3500, "user 종료: HUP·TERM을 무시하면 약 3초에 KILL로 끝난다(3.5초 안)", dt);

  // 자손 정리: 분리된 node(표지)와 같은 그룹의 sleep(그룹)
  const r6 = realRun(host, "p6", ["children"]);
  await waitFor(() => /sleep=\d+/.test(r6.out()));
  const m6 = /detached=(\d+) sleep=(\d+)/.exec(r6.out());
  const [dPid, sPid] = [Number(m6?.[1]), Number(m6?.[2])];
  check(alive(dPid) && alive(sPid), "자손: 시험 전에는 둘 다 살아 있다");
  host.send({ op: "kill", id: "p6", mode: "user" });
  await waitFor(() => !!r6.exited(), 6000);
  check(!alive(dPid) && !alive(sPid), "자손: exit 사건 전에 분리된 node와 sleep이 모두 사라진다", { dPid: alive(dPid), sPid: alive(sPid) });

  // shutdown은 2.5초 안
  const r7 = realRun(host, "p7", ["ignore-hup-term"]);
  await waitFor(() => !!r7.spawned());
  await sleep(300);
  t0 = Date.now();
  host.send({ op: "kill", id: "p7", mode: "shutdown" });
  await waitFor(() => !!r7.exited(), 6000);
  dt = Date.now() - t0;
  check(dt < 2600 && dt >= 1800, "shutdown 종료: HUP·TERM을 무시해도 2.5초 안에 끝난다", dt);

  // 스스로 끝난 PTY도 exit를 한 번 낸다
  const r9 = realRun(host, "pself", ["exit-after", "200"]);
  await waitFor(() => !!r9.exited());
  check(r9.events.filter((e) => e.ev === "exit").length === 1, "스스로 끝나면 exit가 한 번 나온다");
} finally {
  for (const { host: h, id, exited } of liveIds) if (!exited()) h.send({ op: "kill", id, mode: "shutdown" });
  await waitFor(() => liveIds.every((l) => l.exited()), 6000); // 정리가 끝나야 분리된 자식이 남지 않는다
}

// 가짜 PTY와 가짜 프로세스 표로 종료 사다리의 예외 경로를 본다
{
  function fakePtyHost(listImpl: () => Promise<ProcInfo[]>) {
    const sigs: { sig: string; at: number; pid: number }[] = [];
    let exitFn: (e: { exitCode: number; signal?: number }) => void = () => {};
    const fakePty = { pid: 4242, onData() {}, onExit: (fn: typeof exitFn) => void (exitFn = fn), write() {}, resize() {}, pause() {}, resume() {}, kill() {} };
    const t0 = Date.now();
    const procs = {
      list: listImpl,
      kill: (pid: number, sig: string) => {
        sigs.push({ sig, at: Date.now() - t0, pid });
        if (sig === "SIGKILL" && pid === 4242) exitFn({ exitCode: 0, signal: 9 });
      },
    };
    const h = createPtyHost({ loadPty: async () => ({ spawn: () => fakePty }), procs: procs as never, platform: "darwin" });
    const evs: PtyHostEvent[] = [];
    h.onEvent((e) => evs.push(e));
    h.send({ op: "spawn", id: "f", file: "x", args: [], cwd: "/", env: {}, cols: 80, rows: 24 });
    return { h, sigs, evs, exited: () => evs.some((e) => e.ev === "exit") };
  }
  const stubborn = (delay = 0) => async (): Promise<ProcInfo[]> => (await sleep(delay), [{ pid: 4242, pgid: 4242, startedAt: 0, hasToken: () => false }]);

  // 프로세스 조회가 계속 실패해도 TUI 자신에게 신호가 가고 끝내 exit가 나온다
  const f1 = fakePtyHost(async () => { throw new Error("ps failed"); });
  await sleep(100);
  f1.h.send({ op: "kill", id: "f", mode: "user" });
  await waitFor(f1.exited, 6000);
  check(f1.sigs.some((x) => x.sig === "SIGHUP") && f1.sigs.some((x) => x.sig === "SIGKILL") && f1.exited(), "조회 실패: 알던 대상(TUI)에 HUP과 마지막 KILL을 보내고 exit가 나온다", f1.sigs);

  // 조회 결과에 pid 1이나 서버 자신이 섞여 있어도 그들에게는 신호를 보내지 않는다
  const f0 = fakePtyHost(async () => [
    { pid: 4242, pgid: 4242, startedAt: 0, hasToken: () => false },
    { pid: 1, pgid: 4242, startedAt: 0, hasToken: () => false },
    { pid: process.pid, pgid: 999, startedAt: 0, hasToken: () => false },
    { pid: 777, pgid: 999, startedAt: 0, hasToken: () => true }, // 서버와 같은 그룹
  ]);
  await sleep(100);
  f0.h.send({ op: "kill", id: "f", mode: "user" });
  await waitFor(f0.exited, 6000);
  check(f0.sigs.some((x) => x.pid === 4242) && f0.sigs.every((x) => x.pid === 4242), "pid 1·서버 자신·서버와 같은 그룹은 종료 신호에서 빠지고 TUI에만 신호가 간다", f0.sigs);

  // shutdown은 조회가 느려도 2.5초 상한 근처에서 KILL한다
  const f2 = fakePtyHost(stubborn(800));
  await sleep(100);
  const s2 = Date.now();
  f2.h.send({ op: "kill", id: "f", mode: "shutdown" });
  await waitFor(f2.exited, 6000);
  check(f2.exited() && Date.now() - s2 < 3300 && f2.sigs.some((x) => x.sig === "SIGKILL"), "shutdown 상한: 느린 프로세스 표에서도 상한 근처에서 KILL한다", Date.now() - s2);

  // user 정리가 도는 중 shutdown이 오면 TERM 단계를 건너뛰고 상한 안에 끝낸다
  const f3 = fakePtyHost(stubborn());
  await sleep(100);
  const s3 = Date.now();
  f3.h.send({ op: "kill", id: "f", mode: "user" });
  await sleep(1500);
  f3.h.send({ op: "kill", id: "f", mode: "shutdown" });
  await waitFor(f3.exited, 6000);
  check(f3.exited() && !f3.sigs.some((x) => x.sig === "SIGTERM") && Date.now() - s3 < 2700, "승격: 도는 중인 user 정리가 shutdown으로 올라 TERM 없이 약 2초에 KILL한다", { ms: Date.now() - s3, sigs: f3.sigs });
}

// 부팅 때 남은 자손 정리
{
  const killed: number[] = [];
  const mk = (pid: number, pgid: number, startedAt: number, token?: string): ProcInfo => ({ pid, pgid, startedAt, hasToken: (t) => t === token });
  const table = (list: ProcInfo[]) => ({ list: async () => list, kill: (pid: number) => void killed.push(pid) });
  const rec = { pid: 100, token: "tok", startedAt: 100_000 };
  const serverStartedAt = 200_000;
  let n = await sweepOrphans(rec, serverStartedAt, table([mk(100, 100, 100_500), mk(101, 100, 150_000), mk(900, 900, 150_000), mk(555, 555, 50, "tok")]), { bootedAt: 0, selfPid: 424242 });
  check(n === 3 && killed.sort().join() === "100,101,555", "고아 정리: 표지 일치와 그룹+시간창 안은 끈다", killed);
  killed.length = 0;
  n = await sweepOrphans(rec, serverStartedAt, table([mk(100, 100, 10_000), mk(101, 100, 20_000)]), { bootedAt: 0, selfPid: 424242 });
  check(n === 0 && killed.length === 0, "고아 정리: 그룹만 같고 표지가 없고 터미널 시작 전이면 안 끈다(pid 재사용)", killed);
  killed.length = 0;
  n = await sweepOrphans(rec, serverStartedAt, table([mk(101, 100, 10_000, "tok"), mk(102, 100, 150_000)]), { bootedAt: 0, selfPid: 424242 });
  check(killed.sort().join() === "101,102", "고아 정리: 대표가 죽었고 그룹 안에 표지가 보이는 구성원이 있으면 그룹을 끈다", killed);
  killed.length = 0;
  const opts = { bootedAt: 0, selfPid: 424242 };
  n = await sweepOrphans(rec, serverStartedAt, table([mk(100, 100, 190_000), mk(101, 100, 190_000)]), opts);
  check(n === 0 && killed.length === 0, "고아 정리: 재부팅 뒤 같은 pid가 서버 시작 직전에 떠 있으면(시작 시각 불일치) 안 끈다", killed);
  n = await sweepOrphans(rec, serverStartedAt, table([mk(100, 100, 100_500), mk(101, 100, 100_500)]), { bootedAt: 150_000, selfPid: 424242 });
  check(n === 0 && killed.length === 0, "고아 정리: 기록이 시스템 부팅보다 이르면 아무것도 안 끈다", killed);
  n = await sweepOrphans({ pid: 700, token: "tok", startedAt: 100_000 }, serverStartedAt, table([mk(700, 700, 100_500), mk(777, 700, 100_500, "tok"), mk(780, 780, 100_500, "tok"), mk(1, 1, 0, "tok")]), { bootedAt: 0, selfPid: 777 });
  check(n === 1 && killed.join() === "780", "고아 정리: 서버 자신과 그 그룹, pid 1은 언제나 뺀다", killed);
  check(
    environHasToken("PATH=/usr/bin\0AETHER_TERMINAL_TOKEN=abc-123\0HOME=/root\0", "abc-123") &&
      !environHasToken("AETHER_TERMINAL_TOKEN=abc-1234\0", "abc-123") &&
      !environHasToken("OTHER_AETHER_TERMINAL_TOKEN=abc-123\0", "abc-123") &&
      !environHasToken("", "abc-123") &&
      !environHasToken("AETHER_TERMINAL_TOKEN=\0", ""),
    "리눅스 environ 파싱: 정확한 표지 항목만 일치하고 접두·빈 값은 거른다",
  );
}

// 불러오기 실패
{
  const warns: unknown[] = [];
  const origWarn = console.warn;
  console.warn = (...a: unknown[]) => void warns.push(a);
  const h = createPtyHost({ loadPty: async () => { throw new Error("no addon"); } });
  const evs: PtyHostEvent[] = [];
  h.onEvent((e) => evs.push(e));
  for (const id of ["x", "y"]) h.send({ op: "spawn", id, file: "/bin/sh", args: [], cwd: "/", env: {}, cols: 80, rows: 24 });
  await waitFor(() => evs.length >= 2);
  console.warn = origWarn;
  check(evs.length === 2 && evs.every((e) => e.ev === "error" && e.code === "unavailable"), "불러오기 실패: spawn마다 error{unavailable}");
  check(warns.length === 1, "불러오기 실패: 경고는 한 번만", warns.length);
}

// ---------- 화면 거울과 흐름 제어 (가짜 host) ----------
console.log("[화면 거울]");
function fakeHost() {
  const listeners = new Set<(e: PtyHostEvent) => void>();
  const sent: PtyHostRequest[] = [];
  const h: PtyHost & { emit(e: PtyHostEvent): void; sent: PtyHostRequest[] } = {
    send: (r) => void sent.push(r),
    onEvent: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    emit: (e) => listeners.forEach((fn) => fn(e)),
    sent,
  };
  return h;
}
async function mkRun(cols = 80, rows = 24, owner?: string) {
  const h = fakeHost();
  const run = await TerminalRun.create({ id: "t", host: h, spawn: { file: "x", args: [], cwd: "/", env: {}, cols, rows }, owner });
  h.emit({ ev: "spawned", id: "t", pid: 1, token: "tok", startedAt: Date.now() });
  await run.started();
  const emit = (data: string) => h.emit({ ev: "data", id: "t", data });
  return { h, run, emit };
}
type Msg = Parameters<Parameters<typeof TerminalRun.prototype.attach>[0]["send"]>[0];
function viewer(clientId = "v1") {
  const msgs: (Msg & { at?: number })[] = [];
  return {
    msgs,
    v: { clientId, send: (m: Msg) => void msgs.push({ ...m, at: Date.now() }), close: () => {} },
    outChars: () => msgs.reduce((n, m) => n + (m.t === "out" ? m.data.length : 0), 0),
    outs: () => msgs.filter((m) => m.t === "out").length,
  };
}
const linesOf = (t: any) => {
  const b = t.buffer.active;
  const l: string[] = [];
  for (let i = 0; i < b.length; i++) l.push(b.getLine(i)?.translateToString(true) ?? "");
  return l.join("\n");
};
const settle = () => sleep(150);
const mirrorOf = (run: unknown) => (run as { term: any }).term;

{
  // 스냅샷 복원
  const { run, emit } = await mkRun(60, 20);
  emit("\x1b[?1049h\x1b[2J\x1b[3;5Hhello\x1b[10;20HX\x1b[5;7H");
  await settle();
  const v = viewer();
  run.attach(v.v);
  const snap = v.msgs[0] as Extract<Msg, { t: "snapshot" }>;
  const t2 = new Terminal({ cols: 60, rows: 20, scrollback: 2000, allowProposedApi: true });
  await new Promise<void>((r) => t2.write(snap.data, r));
  const [b1, b2] = [mirrorOf(run).buffer.active, t2.buffer.active];
  check(snap.t === "snapshot" && /\x1b\[5;7H$/.test(snap.data), "스냅샷 끝에 커서 절대 위치(ESC[y+1;x+1H)가 붙는다");
  check(b2.type === "alternate" && linesOf(mirrorOf(run)) === linesOf(t2) && b1.cursorX === b2.cursorX && b1.cursorY === b2.cursorY, "스냅샷을 새 터미널에 쓰면 글자와 커서(대체 화면 포함)가 같다", [b1.cursorX, b1.cursorY, b2.cursorX, b2.cursorY]);
}
{
  // 출력 도중 접속
  const { run, emit, h } = await mkRun(80, 24);
  for (let i = 0; i < 50; i++) emit(`line-${i}\r\n`);
  const v = viewer();
  run.attach(v.v); // 묶음 안에 남은 출력이 있는 채로 접속
  for (let i = 50; i < 100; i++) emit(`line-${i}\r\n`);
  await settle();
  const t2 = new Terminal({ cols: 80, rows: 24, scrollback: 2000, allowProposedApi: true });
  for (const m of v.msgs) if (m.t === "snapshot" || m.t === "out") await new Promise<void>((r) => t2.write(m.data, r));
  check(linesOf(t2) === linesOf(mirrorOf(run)) && linesOf(t2).includes("line-99"), "출력 도중 접속: 스냅샷 + 이후 출력으로 만든 화면 = 거울 화면");
  h.emit({ ev: "exit", id: "t", code: 0, signal: null });
  await settle();
  check(v.msgs.at(-1)?.t === "exit", "exit 사건이 화면에 전해진다");
}
{
  // 묶기
  const { run, emit } = await mkRun();
  const v = viewer();
  run.attach(v.v);
  v.msgs.length = 0;
  const t0 = Date.now();
  emit("a");
  await sleep(10);
  emit("b");
  await sleep(10);
  emit("c");
  await sleep(150);
  check(v.outs() === 1 && v.outChars() === 3, "묶기: 짧은 시간의 출력은 out 하나로 온다", v.msgs);
  check((v.msgs[0].at ?? 0) - t0 >= 40, "묶기: 평소에는 약 48ms 뒤에 보낸다", (v.msgs[0].at ?? 0) - t0);
  v.msgs.length = 0;
  run.input("v1", 1, "k", false);
  const t1 = Date.now();
  emit("d");
  await sleep(100);
  check(v.outs() === 1 && (v.msgs[0].at ?? 0) - t1 < 40, "묶기: 입력 직후에는 약 16ms 뒤에 보낸다", (v.msgs[0]?.at ?? 0) - t1);
}
{
  // 크레딧
  const { run, emit } = await mkRun();
  const v = viewer();
  run.attach(v.v);
  const snapLen = (v.msgs[0] as { data: string }).data.length; // 스냅샷도 크레딧을 쓴다
  v.msgs.length = 0;
  const chunk = "y".repeat(32 * 1024);
  for (let i = 0; i < 16; i++) emit(chunk); // 512K
  await settle();
  check(v.outChars() === TERMINAL_LIMITS.creditChars - snapLen, "크레딧: ack 없는 화면은 256K에서 멈춘다", v.outChars());
  run.ack("v1", 128 * 1024);
  check(v.outChars() === TERMINAL_LIMITS.creditChars - snapLen + 128 * 1024, "크레딧: ack가 풀어 준다", v.outChars());
  v.msgs.length = 0;
  for (let i = 0; i < 160; i++) emit(chunk); // 5M 더
  await settle();
  const pendLen = ([...(run as any).viewers][0] as { pending: string; needSnapshot: boolean });
  check(pendLen.needSnapshot && pendLen.pending === "", "크레딧: 보류가 4M를 넘으면 버리고 스냅샷 대기로 바뀐다");
  run.ack("v1", 10 * 1024 * 1024);
  check(v.msgs.filter((m) => m.t === "snapshot").length === 1, "크레딧: ack 뒤 스냅샷이 한 번 간다");
}
{
  // 거울 압력
  const { run, emit, h } = await mkRun();
  const big = "z".repeat(5 * 1024 * 1024);
  emit(big);
  check(h.sent.some((r) => r.op === "pause"), "거울 압력: 4M를 넘으면 pause");
  await waitFor(() => h.sent.some((r) => r.op === "resume"), 10000);
  check(h.sent.some((r) => r.op === "resume"), "거울 압력: 1M 미만이 되면 resume");
  h.sent.length = 0;
  emit(big);
  check(h.sent.some((r) => r.op === "pause"), "거울 압력: 다시 pause");
  run.input("v1", 1, "q", true);
  const ops = h.sent.map((r) => r.op);
  check(ops.indexOf("resume") > ops.indexOf("pause") && ops.includes("write"), "거울 압력: 멈춘 동안 입력이 오면 바로 resume", ops);
  h.sent.length = 0;
  emit(big);
  check(!h.sent.some((r) => r.op === "pause"), "거울 압력: 입력 뒤 2초는 다시 멈추지 않는다");
  for (let i = 0; i < 3; i++) emit(big); // 쌓인 양이 절대 상한(16M)을 넘는다
  check(h.sent.some((r) => r.op === "pause"), "거울 압력: 입력 직후여도 절대 상한을 넘으면 pause");
  h.sent.length = 0;
  run.input("v1", 2, "q", false);
  check(!h.sent.some((r) => r.op === "resume"), "거울 압력: 절대 상한을 넘은 동안은 입력이 와도 resume하지 않는다");
}
{
  // 입력 순번
  const { run, h } = await mkRun();
  const r = [run.input("c", 1, "a", false), run.input("c", 1, "a", false), run.input("c", 3, "x", false), run.input("c", 2, "b", false), run.input("d", 1, "z", false)];
  check("ok" in r[0] && "dup" in r[1] && "gap" in r[2] && (r[2] as { gap: number }).gap === 2 && "ok" in r[3] && "ok" in r[4], "입력 순번: 중복은 무시, 건너뛰면 gap(expected), 새 clientId는 1부터", r);
  check(h.sent.filter((q) => q.op === "write").length === 3, "입력 순번: 중복·건너뛴 입력은 PTY에 쓰지 않는다");
}
{
  // 크기 주인
  const { run, h } = await mkRun(80, 24, "a");
  const v = viewer("a");
  run.attach(v.v);
  v.msgs.length = 0;
  run.input("b", 1, "k", false);
  check(run.owner === "a" && v.msgs.length === 0, "크기 주인: claim:false 입력은 주인을 안 바꾼다");
  run.input("b", 2, "k", true);
  check(run.owner === "b" && v.msgs.some((m) => m.t === "size" && m.owner === "b"), "크기 주인: claim 입력이 주인을 바꾸고 size를 알린다");
  run.resize("a", 100, 30);
  const sz = v.msgs.filter((m) => m.t === "size").at(-1) as Extract<Msg, { t: "size" }>;
  check(run.owner === "a" && run.cols === 100 && run.rows === 30 && sz.cols === 100 && h.sent.some((q) => q.op === "resize"), "크기 주인: resize가 주인과 크기를 바꾸고 PTY에도 전한다");
  let threw = false;
  try {
    run.resize("a", 5, 24);
  } catch (e) {
    threw = e instanceof RangeError;
  }
  check(threw && run.cols === 100, "크기 주인: 범위 밖 크기는 RangeError");
}
{
  // 대용량 + 느린 화면
  const { run, emit } = await mkRun();
  const v = viewer();
  run.attach(v.v);
  v.msgs.length = 0;
  let maxPending = 0;
  const chunk = ("w".repeat(79) + "\r\n").repeat(800); // 64K
  for (let i = 0; i < 320; i++) {
    // 20MB
    emit(chunk);
    if (i % 8 === 0) {
      await sleep(5);
      const vs = [...(run as any).viewers][0] as { pending: string };
      maxPending = Math.max(maxPending, vs.pending.length);
    }
  }
  emit("\r\nTHE-END");
  await settle();
  check(maxPending <= TERMINAL_LIMITS.pendingMaxChars + TERMINAL_LIMITS.batchMaxChars * 2, "대용량: 느린 화면의 보류량이 4M+묶음을 넘지 않는다", maxPending);
  for (let i = 0; i < 20; i++) {
    run.ack("v1", 10 * 1024 * 1024);
    await settle();
  }
  const t2 = new Terminal({ cols: 80, rows: 24, scrollback: 2000, allowProposedApi: true });
  for (const m of v.msgs) if (m.t === "snapshot" || m.t === "out") await new Promise<void>((r) => t2.write(m.data, r));
  check(linesOf(t2).trimEnd().endsWith("THE-END"), "대용량: ack 뒤 마지막 줄이 일치한다");
}
{
  // 스크롤백 상한
  const { run, emit } = await mkRun(80, 24);
  for (let i = 0; i < 3000; i++) emit(`l${i}\r\n`);
  await settle();
  const len = mirrorOf(run).buffer.active.length;
  check(len <= 24 + TERMINAL_LIMITS.scrollback, "스크롤백: 2000줄을 넘지 않는다", len);
}

{
  // 입력 순번과 ack 길이 검증, 끝난 실행 단위에 접속
  const { run, h } = await mkRun();
  const bad = (f: () => void) => {
    try {
      f();
      return false;
    } catch (e) {
      return e instanceof RangeError;
    }
  };
  check(bad(() => run.input("c", NaN, "a", false)) && bad(() => run.input("c", 1.5, "a", false)) && bad(() => run.input("c", 0, "a", false)), "입력 순번이 정수가 아니거나 1 미만이면 RangeError");
  check(bad(() => run.ack("c", NaN)) && bad(() => run.ack("c", -1)) && bad(() => run.ack("c", 1.5)), "ack 길이가 정수가 아니거나 음수면 RangeError");
  check("ok" in run.input("c", 1, "a", false), "검증에 걸린 입력은 순번 상태를 망가뜨리지 않는다");
  h.emit({ ev: "exit", id: "t", code: 0, signal: null });
  await settle();
  const v = viewer();
  let closed = false;
  const off = run.attach({ ...v.v, close: () => void (closed = true) });
  check(v.msgs.length === 1 && v.msgs[0].t === "exit" && closed && ((run as any).viewers as Set<unknown>).size === 0 && typeof off === "function", "끝난 실행 단위에 접속하면 exit만 보내고 닫는다");
}

{
  // 화면 수·입력 순번 기억 수에는 상한이 있다
  const { run } = await mkRun();
  const closed: string[] = [];
  const n = TERMINAL_LIMITS.maxViewers + 3;
  for (let i = 0; i < n; i++) run.attach({ ...viewer(`c${i}`).v, close: () => void closed.push(`c${i}`) });
  const viewers = (run as any).viewers as Set<unknown>;
  check(viewers.size === TERMINAL_LIMITS.maxViewers && closed.length === 3 && closed[0] === "c0", "화면이 상한을 넘으면 가장 오래된 화면을 닫는다", [viewers.size, closed]);
  for (let i = 0; i < TERMINAL_LIMITS.maxSeqClients + 5; i++) run.input(`k${i}`, 1, "x", false);
  check(((run as any).lastSeq as Map<string, number>).size === TERMINAL_LIMITS.maxSeqClients, "입력 순번 기억은 상한을 넘지 않는다");
}

console.log(`\n${fail === 0 ? "✅" : "❌"} 통과 ${pass} / 실패 ${fail}`);
process.exit(fail === 0 ? 0 : 1);
