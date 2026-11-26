/**
 * whois 인자 시험: 가짜 tailscale CLI가 받은 인자를 기록한다. IPv6 피어는 대괄호로 감싸 넘겨야 한다.
 * 실제 tailscale은 실행하지 않는다. 값은 전부 시험용 예시.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-whois-"));
const argsFile = path.join(dir, "args.txt");
const cli = path.join(dir, "tailscale");
fs.writeFileSync(cli, `#!/bin/sh\necho "$@" > "${argsFile}"\necho '{"UserProfile":{"LoginName":"owner@example.com"}}'\n`, { mode: 0o755 });
process.env.AETHER_DATA_DIR = dir;
process.env.AETHER_TAILSCALE_CLI = cli;

const { tailscaleResolver, resetTailscaleCliCache } = await import("../auth/tailscale");

let pass = 0, fail = 0;
function check(cond: boolean, name: string, extra = "") {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${extra ? " — " + extra : ""}`);
  cond ? pass++ : fail++;
}

try {
  for (const [ip, want] of [["192.0.2.1", "192.0.2.1:4433"], ["2001:db8::1234:5678", "[2001:db8::1234:5678]:4433"]] as const) {
    resetTailscaleCliCache();
    fs.rmSync(argsFile, { force: true });
    const id = await tailscaleResolver(ip, 4433);
    const got = fs.readFileSync(argsFile, "utf8").trim();
    check(id?.login === "owner@example.com" && got === `whois --json ${want}`, `${ip} 인자`, got);
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass} 통과 / ${fail} 실패`);
process.exit(fail ? 1 : 0);
