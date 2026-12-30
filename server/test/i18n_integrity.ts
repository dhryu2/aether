/**
 * 서버 i18n 사전 무결성 — ko/en 빈 값, en의 한글, {param} 자리표시자, 코드가 쓰는 정적 키의 존재.
 * 모델은 부르지 않는다.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { notice } from "../i18n/notice";
import { notify } from "../i18n/notify";
import { routes } from "../i18n/routes";

const dict = { ...notify, ...notice, ...routes };
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

let fail = 0;
function check(name: string, bad: string[]) {
  console.log(`  ${bad.length ? "❌" : "✅"} ${name}${bad.length ? ` — ${bad.join(", ").slice(0, 600)}` : ""}`);
  if (bad.length) fail++;
}
const keys = Object.keys(dict);
const params = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort().join();

check("ko·en이 비어 있지 않다", keys.filter((k) => !dict[k].ko?.trim() || !dict[k].en?.trim()));
check("en에 한글이 없다", keys.filter((k) => /[가-힣]/.test(dict[k].en)));
check("ko와 en의 {param}이 같다", keys.filter((k) => params(dict[k].ko) !== params(dict[k].en)));

const SKIP = new Set(["node_modules", "test", "spikes"]);
const sources = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (SKIP.has(e.name)) return [];
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sources(p) : e.name.endsWith(".ts") ? [p] : [];
  });
const used = sources(root).flatMap((file) =>
  [...fs.readFileSync(file, "utf8").matchAll(/\bst\(\s*(["'`])([^"'`$\n]+)\1/g)].map((m) => ({ key: m[2], file: path.relative(root, file) })),
);
check("정적 st() 키를 실제로 읽었다", used.length ? [] : ["0건"]);
check("정적 st() 키가 모두 사전에 있다", used.filter((u) => !(u.key in dict)).map((u) => `${u.key} (${u.file})`));

console.log(`\ni18n_integrity: ${fail === 0 ? "PASS" : `${fail} FAIL`}`);
process.exit(fail === 0 ? 0 : 1);
