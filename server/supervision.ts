/**
 * 관리 앱이 서버를 자식으로 띄울 때의 약속: 부모 감시와 관리 토큰.
 * 환경 변수는 import 때 읽고 바로 지운다(에이전트 자식 프로세스가 물려받지 않게). 감시가 꺼져 있으면 아무 일도 하지 않는다.
 */
const rawToken = process.env.AETHER_ADMIN_TOKEN;
const watching = process.env.AETHER_PARENT_WATCH === "1";
delete process.env.AETHER_ADMIN_TOKEN;
delete process.env.AETHER_PARENT_WATCH;

/** 관리 API 토큰. 32자보다 짧으면 없는 것으로 본다. */
export const adminToken: string | undefined = rawToken && rawToken.length >= 32 ? rawToken : undefined;

/** 관리 앱이 부모 감시 모드로 띄운 서버인지. 운영 설정 폴더 바로가기 갱신처럼 설치본 전용 동작에만 쓴다. */
export const isParentSupervised: boolean = watching;

/** 부모가 죽어 stdin이 닫히면 스스로 끝난다(SIGTERM 처리기가 있으면 그것을 거친다). */
export function watchParent(): void {
  if (!watching) return;
  // 윈도우에서 자기에게 SIGTERM을 보내면 처리기 없이 강제 종료되므로 처리기를 직접 부른다.
  const stop = () => {
    if (process.listenerCount("SIGTERM") > 0) process.emit("SIGTERM");
    else process.exit(0);
  };
  process.stdin.on("end", stop);
  process.stdin.on("close", stop);
  process.stdin.resume();
  process.stdout.on("error", () => {}); // 부모가 죽은 뒤 쓰기의 EPIPE가 치명 오류로 번지지 않게
}

/** 듣기 시작 알림 직후 일반 서버에서 실행할 후속 작업(설치본 바로가기 갱신 등). */
let listeningHook: ((port: number) => void) | undefined;

/** 일반 서버의 듣기 시작 알림에 후속 작업을 등록한다. */
export function onListeningAnnounced(fn: (port: number) => void): void {
  listeningHook = fn;
}

/** 듣기 시작을 부모에게 알린다. 감시가 켜져 있을 때만 쓴다. */
export function announceListening(port: number, setup = false): void {
  if (!watching) return;
  process.stdout.write(`aether-listening ${port}${setup ? " setup" : ""}\n`);
  if (!setup) listeningHook?.(port);
}
