/**
 * 리눅스 헤드리스: 설정·데이터 위치, 데스크톱 연동의 무동작, systemd 유닛 생성. 임시 폴더만 쓰고 systemd는 건드리지 않는다. 모델 호출 0.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canPickFolder, openBrowser, pickFolder, SETUP_URL_FILE, writeSetupUrlFile, writeShortcut } from "../setup/desktop";
import { appPaths, isInsideDir } from "../setup/paths";

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  cond ? pass++ : fail++;
}

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-linux-")));

console.log("위치");
const lin = appPaths("linux", {}, "/home/u");
check(lin.configDir === path.join("/home/u", ".config", "aether"), "리눅스 설정 폴더", lin.configDir);
check(lin.defaultDataDir === path.join("/home/u", ".local", "share", "aether"), "리눅스 데이터 폴더", lin.defaultDataDir);
check(lin.configFile === path.join(lin.configDir, "config.json"), "설정 파일은 설정 폴더 안");
const xdg = appPaths("linux", { XDG_CONFIG_HOME: " /x/cfg ", XDG_DATA_HOME: "/x/data" }, "/home/u");
check(xdg.configDir === path.join("/x/cfg", "aether") && xdg.defaultDataDir === path.join("/x/data", "aether"), "XDG 변수가 기본 위치를 덮는다", xdg);
check(appPaths("linux", { XDG_CONFIG_HOME: "  " }, "/home/u").configDir === lin.configDir, "빈 XDG 값은 무시한다");
const based = appPaths("linux", { AETHER_APP_BASE: tmp, XDG_CONFIG_HOME: "/x" }, "/home/u");
check(based.configDir === tmp && based.defaultDataDir === path.join(tmp, "data"), "AETHER_APP_BASE가 XDG보다 우선");
const mac = appPaths("darwin", { XDG_CONFIG_HOME: "/x", XDG_DATA_HOME: "/y" }, "/Users/u");
check(mac.configDir === path.join("/Users/u", "Library", "Application Support", "Aether") && mac.defaultDataDir === path.join(mac.configDir, "data"), "맥 위치는 그대로");
const win = appPaths("win32", { XDG_CONFIG_HOME: "/x" }, "/h");
check(win.configDir === path.join("/h", "AppData", "Roaming", "Aether") && win.defaultDataDir === path.join("/h", "AppData", "Local", "Aether", "data"), "윈도우 위치는 그대로");

check(!isInsideDir(path.join(tmp, "Data", "a"), path.join(tmp, "data"), "linux"), "리눅스는 대소문자를 구분한다");
check(isInsideDir(path.join(tmp, "data", "a"), path.join(tmp, "data"), "linux"), "안쪽 폴더는 안쪽이다");

console.log("데스크톱 연동");
const bin = path.join(tmp, "bin");
fs.mkdirSync(bin);
const mark = path.join(tmp, "opened");
fs.writeFileSync(path.join(bin, "xdg-open"), `#!/bin/sh\necho "$1" >> "${mark}"\n`, { mode: 0o755 });
const env = { PATH: `${bin}:/bin:/usr/bin` };
const waitMark = async (ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end && !fs.existsSync(mark);) await new Promise((r) => setTimeout(r, 20));
  return fs.existsSync(mark);
};
openBrowser("http://127.0.0.1:1/", "linux", { ...env, DISPLAY: "", WAYLAND_DISPLAY: "" });
check(!(await waitMark(500)), "화면이 없으면 xdg-open을 띄우지 않는다");
for (const name of ["DISPLAY", "WAYLAND_DISPLAY"]) {
  openBrowser("http://127.0.0.1:1/", "linux", { ...env, [name]: ":0" });
  check(await waitMark(5000), `${name}가 있으면 xdg-open을 띄운다`);
  fs.rmSync(mark, { force: true });
}

const cfg = path.join(tmp, "cfg");
check(writeShortcut(cfg, 8787, "linux", "?setup=dummy") === undefined && !fs.existsSync(cfg), "리눅스는 바로가기를 만들지 않는다");
check(writeSetupUrlFile(cfg, "http://127.0.0.1:8787/?setup=dummy", "darwin") === undefined && !fs.existsSync(cfg), "맥은 주소 파일을 만들지 않는다");
const urlFile = writeSetupUrlFile(cfg, "http://127.0.0.1:8787/?setup=dummy", "linux");
check(urlFile === path.join(cfg, SETUP_URL_FILE) && fs.readFileSync(urlFile, "utf8") === "http://127.0.0.1:8787/?setup=dummy\n", "리눅스는 첫 설정 주소 파일을 쓴다");
check((fs.statSync(urlFile!).mode & 0o777) === 0o600, "주소 파일은 0600");

check(!canPickFolder("linux") && canPickFolder("darwin") && canPickFolder("win32"), "폴더 창은 맥·윈도우만");
check(await pickFolder(undefined, "linux", async () => ({ stdout: "/x\n" })).then(() => false, () => true), "리눅스 폴더 창 요청은 throw");

console.log("systemd 유닛");
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const home = path.join(tmp, "home");
fs.mkdirSync(home);
const run = (script: string, extra: NodeJS.ProcessEnv = {}) =>
  spawnSync("bash", [script, "--dry-run"], { encoding: "utf8", env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, ...extra } });
const r = run(path.join(repo, "deploy", "linux", "install-systemd.sh"));
const unit = r.stdout;
check(r.status === 0, "--dry-run 성공", r.stderr);
check(["[Unit]", "[Service]", "[Install]"].every((s) => unit.split("\n").includes(s)), "세 구역이 있다", unit);
for (const line of ["Restart=on-failure", "RestartSec=5", "Environment=AETHER_SUPERVISED=1", "Environment=AETHER_SETUP_NO_BROWSER=1", "WantedBy=default.target"]) {
  check(unit.split("\n").includes(line), line);
}
check(!/@[A-Z]+@/.test(unit), "자리표시자가 남지 않는다", unit);
check(unit.includes(`ExecStart="${process.execPath}" --import tsx start.ts\n`), "절대 경로 node로 start.ts를 띄운다", unit);
check(unit.includes(`WorkingDirectory=${fs.realpathSync(path.join(repo, "server"))}\n`), "작업 폴더는 server", unit);
check(fs.readdirSync(home).length === 0, "--dry-run은 HOME에 아무것도 만들지 않는다");

const odd = path.join(tmp, "a b %h&|c");
fs.cpSync(path.join(repo, "deploy", "linux"), path.join(odd, "deploy", "linux"), { recursive: true });
fs.mkdirSync(path.join(odd, "server"));
const o = run(path.join(odd, "deploy", "linux", "install-systemd.sh"), { XDG_CONFIG_HOME: path.join(tmp, "x %y") });
const escaped = path.join(odd, "server").replaceAll("%", "%%");
check(o.status === 0 && o.stdout.includes(`WorkingDirectory=${escaped}\n`), "공백·%·&·| 경로를 그대로 두고 %만 %%로 쓴다", o.stdout || o.stderr);
check(o.stdout.includes(`Environment="XDG_CONFIG_HOME=${path.join(tmp, "x %%y")}"\n`), "XDG 위치를 서비스에 넘긴다", o.stdout);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${fail === 0 ? "✅" : "❌"} linux_setup: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
