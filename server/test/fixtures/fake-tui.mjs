// 시험용 가짜 TUI. 모드는 첫 인자: echo | env | ignore-hup | ignore-hup-term | children | flood <바이트> | exit-after <ms> | cursor
import { spawn } from "node:child_process";

const [mode = "echo", arg] = process.argv.slice(2);
const keepAlive = () => setInterval(() => {}, 1000);

if (mode === "ignore-hup" || mode === "ignore-hup-term") process.on("SIGHUP", () => {});
if (mode === "ignore-hup-term") process.on("SIGTERM", () => {});

if (mode === "env") {
  console.log(JSON.stringify(process.env));
  keepAlive();
} else if (mode === "children") {
  // 분리된 node 자식은 표지로만, 같은 그룹의 sleep은 그룹으로만 찾을 수 있다.
  const detached = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { detached: true, stdio: "ignore" });
  const sleeper = spawn("/bin/sleep", ["600"], { stdio: "ignore" });
  console.log(`children detached=${detached.pid} sleep=${sleeper.pid}`);
  keepAlive();
} else if (mode === "flood") {
  let left = Number(arg);
  const line = "x".repeat(79) + "\r\n";
  const pump = () => {
    while (left > 0) {
      const n = Math.min(left, 80 * 800);
      left -= n;
      if (!process.stdout.write(line.repeat(Math.ceil(n / 80)).slice(0, n))) return void process.stdout.once("drain", pump);
    }
    process.stdout.write("\r\nFLOOD-END\r\n");
  };
  pump();
  keepAlive();
} else if (mode === "exit-after") {
  setTimeout(() => process.exit(0), Number(arg));
} else if (mode === "cursor") {
  process.stdout.write("\x1b[?1049h\x1b[2J\x1b[3;5Hhello\x1b[10;20HX\x1b[5;7H");
  keepAlive();
} else {
  // echo: 시작 인사 후 입력을 그대로 되돌린다
  console.log("fake-tui ready");
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.on("data", (d) => process.stdout.write(d));
  keepAlive();
}
