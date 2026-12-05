/**
 * 배경 요약 서비스·모델 전역 설정 — 가짜 provider, 실제 모델 호출 0.
 * 입구(backgroundDistill)의 역할별 경로, 고른 서비스 실패 시 폴백 차단, 설정 라우트, 과거 검색 요약 줄 인식.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-bgmodel-data-")));
process.env.AETHER_DATA_DIR = DATA;

const { config } = await import("../config");
const mock = await import("./support/mockProvider");
const { __registerProviderForTest } = await import("../providers/registry");
const { backgroundDistill } = await import("../providers/backgroundDistill");
const { writeBackgroundSetting, readBackgroundSetting } = await import("../providers/backgroundSetting");
const { setLocale } = await import("../i18n");
const { PAST_SEARCH_RESULT } = await import("../search/pastSearchResult");
const express = (await import("express")).default;
const { backgroundModelRouter } = await import("../routes/backgroundModel");
import type { DistillOptions, ProviderServices, RuntimeModel } from "../providers/types";

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 300)}`}`);
  cond ? pass++ : fail++;
}
const eq = (name: string, a: unknown, b: unknown) => check(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b });

if (path.resolve(config.dataDir) !== DATA) {
  console.error("임시 데이터 폴더가 아니다");
  process.exit(1);
}

// 세션 서비스(등록하지 않음)와 배경 서비스(가짜 provider로 등록)를 따로 센다.
const sessionCalls: { prompt: string; cwd: string; opts: DistillOptions }[] = [];
const sessionServices = {
  ...mock.mockEntry.services,
  distill: async (prompt: string, cwd: string, opts?: DistillOptions) => {
    sessionCalls.push({ prompt, cwd, opts });
    return "세션 요약";
  },
} as ProviderServices;

const bgCalls: { prompt: string; cwd: string; opts: DistillOptions; argc: number }[] = [];
let bgThrows = false;
let bgModels: RuntimeModel[] = [
  { value: "bg-small", displayName: "Bg Small" },
  { value: "bg-account", displayName: "Account default", followsAccountDefault: true },
  { value: "default", displayName: "Default" },
];
const unregister = __registerProviderForTest({
  ...mock.mockEntry,
  services: {
    ...mock.mockEntry.services,
    distill: async (...args: [string, string, DistillOptions?]) => {
      bgCalls.push({ prompt: args[0], cwd: args[1], opts: args[2], argc: args.length });
      if (bgThrows) throw new Error("배경 서비스 실패");
      return "배경 요약";
    },
    listBackgroundModels: async () => bgModels,
  },
});
const BG = mock.MOCK_PROVIDER;
const reset = () => {
  sessionCalls.length = 0;
  bgCalls.length = 0;
  bgThrows = false;
};

console.log("\n=== 입구 경로(backgroundDistill) ===");
{
  reset();
  eq("(a) 파일이 없으면 기본값", readBackgroundSetting(), { provider: null, model: null });
  const out = await backgroundDistill(sessionServices, "candidate", "p-a", "/repo/alpha");
  check(out === "세션 요약" && sessionCalls.length === 1 && bgCalls.length === 0, "(a) 기본 상태면 세션 서비스를 부른다", { sessionCalls, bgCalls });
  check(sessionCalls[0]?.opts === undefined, "(a) 세션 서비스는 옵션 없이 부른다", sessionCalls[0]);

  reset();
  eq("(b) 서비스와 모델 저장", writeBackgroundSetting({ provider: BG, model: " bg-small " }), { provider: BG, model: "bg-small" });
  const outB = await backgroundDistill(sessionServices, "candidate", "p-b", "/repo/alpha");
  check(outB === "배경 요약" && sessionCalls.length === 0, "(b) candidate는 고른 서비스로만 간다", { sessionCalls });
  eq("(b) 명시 모델로 부른다", bgCalls.map((c) => ({ prompt: c.prompt, cwd: c.cwd, opts: c.opts })), [
    { prompt: "p-b", cwd: "/repo/alpha", opts: { use: "explicit", model: "bg-small" } },
  ]);

  reset();
  writeBackgroundSetting({ provider: BG, model: null });
  await backgroundDistill(sessionServices, "candidate", "p-c", "/repo/alpha");
  check(bgCalls.length === 1 && bgCalls[0].opts === undefined && sessionCalls.length === 0, "(c) 모델이 null이면 옵션 없이(자동 선택) 부른다", { bgCalls, sessionCalls });

  reset();
  writeBackgroundSetting({ provider: BG, model: "bg-small" });
  const outD = await backgroundDistill(sessionServices, "verify", "p-d", "/repo/alpha");
  check(outD === "세션 요약" && sessionCalls.length === 1 && bgCalls.length === 0, "(d) verify는 설정과 무관하게 세션 서비스", { sessionCalls, bgCalls });

  reset();
  bgThrows = true;
  let thrown: unknown;
  try {
    await backgroundDistill(sessionServices, "candidate", "p-e", "/repo/alpha");
  } catch (e) {
    thrown = e;
  }
  check(thrown instanceof Error && thrown.message === "배경 서비스 실패", "(e) 고른 서비스 예외를 그대로 던진다", String(thrown));
  check(sessionCalls.length === 0, "(e) 세션 서비스로 조용히 넘어가지 않는다", sessionCalls);

  reset();
  fs.writeFileSync(path.join(DATA, "background-provider.json"), JSON.stringify({ provider: "no-such-service", model: null }));
  let missing: unknown;
  try {
    await backgroundDistill(sessionServices, "candidate", "p-f", "/repo/alpha");
  } catch (e) {
    missing = e;
  }
  check(missing instanceof Error && sessionCalls.length === 0, "등록되지 않은 서비스가 저장돼 있어도 세션 서비스로 넘어가지 않는다", { missing: String(missing), sessionCalls });

  fs.writeFileSync(path.join(DATA, "background-provider.json"), "{깨진");
  eq("깨진 파일은 기본값으로 읽는다", readBackgroundSetting(), { provider: null, model: null });
  fs.writeFileSync(path.join(DATA, "background-provider.json"), JSON.stringify({ provider: BG, model: "default" }));
  eq("저장 파일의 default 모델은 받지 않는다", readBackgroundSetting(), { provider: null, model: null });
}

console.log("\n=== 설정 라우트 ===");
const app = express();
app.use(express.json());
app.use("/api/background-model", backgroundModelRouter);
const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/background-model`;
const put = async (body: unknown) => {
  const r = await fetch(base, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
try {
  writeBackgroundSetting({ provider: null });
  let r = await fetch(base);
  eq("(f) GET 기본값", { status: r.status, json: await r.json() }, { status: 200, json: { provider: null, model: null } });

  eq("(f) PUT 정상 저장", await put({ provider: BG, model: "bg-small" }), { status: 200, json: { provider: BG, model: "bg-small" } });
  r = await fetch(base);
  eq("(f) GET이 저장값을 돌려준다", await r.json(), { provider: BG, model: "bg-small" });

  eq("(f) PUT 모델 null은 자동 선택", await put({ provider: BG, model: null }), { status: 200, json: { provider: BG, model: null } });
  eq("(f) PUT provider null은 초기화", await put({ provider: null, model: "bg-small" }), { status: 200, json: { provider: null, model: null } });

  const before = readBackgroundSetting();
  const bad = [
    ["미등록 서비스", { provider: "no-such-service", model: null }],
    ["default 모델", { provider: BG, model: "default" }],
    ["대문자 Default 모델", { provider: BG, model: " Default " }],
    ["제어문자 모델", { provider: BG, model: "bad\u0001name" }],
    ["provider 빠짐", { model: "bg-small" }],
    ["모델 형식 숫자", { provider: BG, model: 3 }],
  ] as const;
  for (const [name, body] of bad) {
    const res = await put(body);
    check(res.status === 400 && typeof res.json.error === "string", `(f) PUT ${name}는 400`, res);
  }
  eq("(f) 거부된 PUT은 저장값을 바꾸지 않는다", readBackgroundSetting(), before);

  r = await fetch(`${base}/models?provider=${encodeURIComponent(BG)}`);
  const list = (await r.json()) as { models: RuntimeModel[] };
  eq("(f) 모델 목록은 계정 기본 추종과 default를 뺀다", { status: r.status, values: list.models.map((m) => m.value) }, { status: 200, values: ["bg-small"] });

  bgModels = [];
  r = await fetch(`${base}/models?provider=${encodeURIComponent(BG)}`);
  check(r.status === 200 && Array.isArray(((await r.json()) as { models: unknown[] }).models), "(f) 빈 목록도 200");

  for (const q of ["?provider=no-such-service", "", "?provider="]) {
    r = await fetch(`${base}/models${q}`);
    check(r.status === 400, `(f) 모델 목록 미등록/빈 서비스 400 (${q || "질의 없음"})`, r.status);
  }
} finally {
  server.close();
}

console.log("\n=== 과거 검색 요약 줄 인식 ===");
{
  const { useTempDatabase } = await import("./support/tempDb");
  const { openSessionLetter, replaceSessionLetter, __resetSessionLetterForTest } = await import("../db/sessionLetter");
  const { __setSearchAuditFailure } = await import("../db/searchAudit");
  const { searchToolDef } = await import("../search/agentTool");
  writeBackgroundSetting({ provider: null });
  const tempDb = useTempDatabase("bgmodel");
  __setSearchAuditFailure(() => true);
  try {
    await openSessionLetter();
    await replaceSessionLetter("bg-s1", [{ seq: 1, part: 0, role: "user", ts: Date.UTC(2026, 9, 1), content: "bgtoken 빌드 실패 원인" }], [], {
      displayName: null,
      cwd: "/repo/alpha",
      model: null,
      createdAt: 1,
      lineageId: "bg-s1",
    });
    for (const locale of ["ko", "en"] as const) {
      setLocale(locale);
      reset();
      const result = await searchToolDef().handler({ query: "bgtoken" }, { cwd: "/repo/beta", services: sessionServices, sessionId: "bg-runner" });
      const text = result.content.map((p) => p.text).join("\n");
      check(sessionCalls.length === 1 && text.includes("세션 요약"), `(g) ${locale} 요약 출력이 나온다`, text);
      check(text.includes(locale === "ko" ? "참고용 요약" : "For reference only"), `(g) ${locale} 참고용 안내가 있다`, text);
      check(PAST_SEARCH_RESULT.test(`▸ ${text}`), `(g) ${locale} 요약 출력이 PAST_SEARCH_RESULT와 맞는다`, text.slice(0, 120));
    }
  } finally {
    setLocale("ko");
    __setSearchAuditFailure(null);
    __resetSessionLetterForTest();
    tempDb.dispose();
  }
}

unregister();
fs.rmSync(DATA, { recursive: true, force: true });
console.log(`\n${fail === 0 ? "✅" : "❌"} background_model: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
