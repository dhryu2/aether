//! 묶음 안의 Node 서버를 자식 프로세스로 띄우고 감시한다.
//! 서버와의 약속: stdin 파이프를 닫으면 서버가 스스로 끝난다. stdout 한 줄로 포트를 알린다.
use std::io::{BufRead, BufReader};
#[cfg(not(windows))]
use std::io::Read;
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum State {
    Starting,
    Running(u16),
    Setup(u16),
    Stopped,
    Error,
}

pub enum Cmd {
    Start,
    Stop,
    Restart,
    Quit,
    /// 읽기 스레드가 보낸다: (자식 pid, 포트, 첫 설정 서버인지)
    Announced(u32, u16, bool),
}

#[derive(Debug, PartialEq)]
pub enum Next {
    /// 이 시간만큼 기다렸다가 다시 띄운다
    Restart(Duration),
    Stopped,
    Error,
}

/// 이 시간 안에 MAX_FAILS번 실패하면 더 띄우지 않는다.
const FAIL_WINDOW: Duration = Duration::from_secs(600);
const MAX_FAILS: usize = 5;
const MAX_BACKOFF_SECS: u64 = 30;
/// 서버 stderr 로그가 이 크기를 넘으면 시작할 때 이전 파일(.1)로 한 번 밀어 낸다.
const STDERR_LOG_MAX: u64 = 1_500_000;

/// 자식이 사용자 요청 없이 끝났을 때 다음 행동. fails는 최근 실패 시각이다.
/// 시계를 인자(now)로 받아 시험이 결정적이다. 대기는 1, 2, 4, 8초로 늘어 최대 30초다.
pub fn next_action(now: Instant, code: Option<i32>, fails: &mut Vec<Instant>) -> Next {
    if code == Some(0) {
        return Next::Stopped; // launchd의 SuccessfulExit false와 같은 규칙
    }
    fails.retain(|t| now.saturating_duration_since(*t) < FAIL_WINDOW);
    fails.push(now);
    if fails.len() >= MAX_FAILS {
        return Next::Error;
    }
    Next::Restart(Duration::from_secs((1u64 << (fails.len() - 1)).min(MAX_BACKOFF_SECS)))
}

/// 서버 stderr를 이어 붙일 파일. 크기 상한을 넘었으면 먼저 .1로 밀어 낸다. 열지 못하면 버린다.
fn open_stderr_log() -> Stdio {
    let dir = crate::log_dir();
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("server-stderr.log");
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > STDERR_LOG_MAX) {
        let _ = std::fs::rename(&path, path.with_extension("log.1"));
    }
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path).map(Stdio::from).unwrap_or_else(|_| Stdio::null())
}

/// `aether-listening <port>` 또는 `aether-listening <port> setup`
pub fn parse_announce(line: &str) -> Option<(u16, bool)> {
    let mut it = line.split_whitespace();
    if it.next()? != "aether-listening" {
        return None;
    }
    let port: u16 = it.next()?.parse().ok()?;
    if port == 0 {
        return None;
    }
    match (it.next(), it.next()) {
        (None, _) => Some((port, false)),
        (Some("setup"), None) => Some((port, true)),
        _ => None,
    }
}

/// 포트 공지는 서버를 띄운 직후(Starting)에 한 번만 받는다. 이미 실행 중인 서버가 다시 공지해도 상태를 덮어쓰지 않는다.
fn accepts_announce(state: State) -> bool {
    state == State::Starting
}

/// 설정 폴더: 개발 빌드에서만 AETHER_APP_BASE가 있으면 그 폴더, 아니면 ~/Library/Application Support/Aether
/// (윈도우는 %APPDATA%\Aether). 배포 빌드는 환경 변수로 설정 폴더를 바꿀 수 없다.
pub fn config_dir() -> PathBuf {
    #[cfg(debug_assertions)]
    if let Some(b) = std::env::var_os("AETHER_APP_BASE") {
        return PathBuf::from(b);
    }
    {
        #[cfg(not(windows))]
        { PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join("Library/Application Support/Aether") }
        #[cfg(windows)]
        match std::env::var_os("APPDATA").filter(|a| !a.is_empty()) {
            Some(a) => PathBuf::from(a).join("Aether"),
            None => PathBuf::from(std::env::var_os("USERPROFILE").unwrap_or_default()).join("AppData\\Roaming\\Aether"),
        }
    }
}

/// 묶음의 core 폴더. 개발 시험용으로 환경 변수만 허용한다.
pub fn core_dir() -> PathBuf {
    // 배포 빌드는 환경 변수로 서버 실행 파일 위치를 바꿀 수 없다.
    #[cfg(debug_assertions)]
    if let Some(d) = std::env::var_os("AETHER_MANAGER_CORE_DIR") {
        return PathBuf::from(d);
    }
    let exe = std::env::current_exe().unwrap_or_default();
    #[cfg(not(windows))]
    return exe.parent().map(|p| p.join("../Resources/core")).unwrap_or_default();
    // 설치 폴더\bin\AetherHost.exe: 프로그램 폴더는 실행 파일 폴더의 부모다(설치 프로그램이 ..를 거절하므로 쓰지 않는다)
    #[cfg(windows)]
    return exe.parent().and_then(std::path::Path::parent).map(PathBuf::from).unwrap_or_default();
}

/// 서버가 설치 파일을 받아 두고 끝낼 때 쓰는 종료 코드(server/update/install.ts의 EXIT_CODE_INSTALL).
#[cfg(windows)]
const EXIT_CODE_INSTALL: i32 = 75;

/// 설치 프로그램에 넘길 인자. /D=는 맨 끝이어야 하고 따옴표를 쓰지 않는다(NSIS 규칙).
#[cfg_attr(not(windows), allow(dead_code))]
fn installer_args(dir: &std::path::Path) -> String {
    format!("/S /UPDATE /D={}", dir.display())
}

/// 파일의 SHA-256(소문자 16진수).
#[cfg_attr(not(windows), allow(dead_code))]
fn sha256_hex(path: &std::path::Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    let mut f = std::fs::File::open(path).ok()?;
    let mut h = Sha256::new();
    std::io::copy(&mut f, &mut h).ok()?;
    Some(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// 서버가 서명된 정보로 확인해 적어 둔 해시(`<설치 파일>.sha256`)와 실제 파일의 해시가 같을 때만 true. 기록이 없거나 다르면 false.
#[cfg_attr(not(windows), allow(dead_code))]
fn installer_hash_matches(exe: &std::path::Path) -> bool {
    let mut name = exe.as_os_str().to_owned();
    name.push(".sha256");
    let Ok(want) = std::fs::read_to_string(std::path::PathBuf::from(name)) else { return false };
    let want = want.trim().to_ascii_lowercase();
    !want.is_empty() && sha256_hex(exe).is_some_and(|got| got == want)
}

/// 받아 둔 설치 파일을 띄운다. 띄웠으면 true. 작업 폴더를 updates로 두어 server 폴더가 잠기지 않게 한다.
/// 서버가 확인한 해시와 다른 파일은 실행하지 않는다(받은 뒤 바꿔치기 방지).
#[cfg(windows)]
fn run_installer() -> bool {
    let dir = config_dir().join("updates");
    let exe = dir.join("Aether-update.exe");
    exe.is_file()
        && installer_hash_matches(&exe)
        && std::os::windows::process::CommandExt::raw_arg(Command::new(&exe).current_dir(&dir), installer_args(&core_dir())).spawn().is_ok()
}

/// 사용자의 로그인 셸이 쓰는 PATH. 서버를 띄울 때마다 새로 읽어 새 CLI 설치 후 재시작만으로 반영되게 한다.
#[cfg(not(windows))]
fn login_shell_path() -> String {
    let etc_shells = std::fs::read_to_string("/etc/shells").unwrap_or_default();
    let shell = trusted_shell(std::env::var("SHELL").ok().as_deref(), &etc_shells);
    let Ok(mut child) = Command::new(shell)
        .args(["-ilc", "echo __AETHER_PATH__${PATH}__AETHER_PATH__"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return String::new();
    };
    // 셸 설정이 입력을 기다리며 멈출 수 있다. 5초 뒤에는 포기하고 고정 목록만 쓴다.
    let (tx, rx) = std::sync::mpsc::channel();
    let mut out = child.stdout.take().unwrap();
    std::thread::spawn(move || {
        let mut s = String::new();
        let _ = out.read_to_string(&mut s);
        let _ = tx.send(s);
    });
    let got = rx.recv_timeout(Duration::from_secs(5)).unwrap_or_default();
    let _ = child.kill();
    let _ = child.wait();
    got.split("__AETHER_PATH__").nth(1).unwrap_or("").to_string()
}

/// 로그인 셸로 쓸 실행 파일. 절대경로이고 /etc/shells에 줄로 있을 때만 받고, 아니면 /bin/zsh다.
#[cfg(not(windows))]
fn trusted_shell(shell: Option<&str>, etc_shells: &str) -> String {
    match shell {
        Some(s) if s.starts_with('/') && etc_shells.lines().any(|l| l.trim() == s) => s.to_string(),
        _ => "/bin/zsh".into(),
    }
}

fn new_token() -> Result<String, getrandom::Error> {
    let mut buf = [0u8; 32];
    getrandom::fill(&mut buf)?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

struct Running {
    child: Child,
    stdin: ChildStdin,
}

struct Worker {
    tx: Sender<Cmd>,
    shared: Arc<Mutex<(State, String)>>,
    on_change: Box<dyn Fn(State) + Send>,
    run: Option<Running>,
    fails: Vec<Instant>,
    restart_at: Option<Instant>,
}

impl Worker {
    fn set(&self, s: State) {
        self.shared.lock().unwrap().0 = s;
        (self.on_change)(s);
    }

    fn spawn(&mut self) {
        let core = core_dir();
        let Ok(token) = new_token() else { return self.failed(None) };
        let tmp = config_dir().join("tmp");
        let _ = std::fs::create_dir_all(&tmp);
        #[cfg(not(windows))]
        let _ = std::fs::set_permissions(&tmp, std::os::unix::fs::PermissionsExt::from_mode(0o700));
        #[cfg(not(windows))]
        let home = std::env::var("HOME").unwrap_or_default();
        #[cfg(not(windows))]
        let mut cmd = Command::new(core.join("node/bin/node"));
        #[cfg(windows)]
        let mut cmd = Command::new(core.join("node\\AetherNode.exe"));
        cmd.arg(core.join("server/index.mjs")).current_dir(core.join("server"));
        #[cfg(not(windows))]
        cmd.env("PATH", format!("{}:{home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", login_shell_path()).trim_start_matches(':')).env("TMPDIR", &tmp);
        // 배포 빌드의 설정 폴더는 고정이다. 서버도 물려받은 AETHER_APP_BASE로 다른 폴더를 쓰지 못하게 지운다.
        #[cfg(not(debug_assertions))]
        cmd.env_remove("AETHER_APP_BASE");
        #[cfg(unix)]
        cmd.process_group(0); // 자식 서버를 독립 프로세스 그룹으로 묶어 강제 종료 시 손자 CLI 고아를 막는다
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000); // CREATE_NO_WINDOW: 서버 콘솔 창을 띄우지 않는다
        let spawned = cmd
            .env("NODE_ENV", "production")
            .env("AETHER_PARENT_WATCH", "1")
            .env("AETHER_ADMIN_TOKEN", &token)
            .env("AETHER_SUPERVISED", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(open_stderr_log())
            .spawn();
        let mut child = match spawned {
            Ok(c) => c,
            Err(_) => return self.failed(None),
        };
        let pid = child.id();
        let stdout = child.stdout.take().unwrap();
        let stdin = child.stdin.take().unwrap();
        let tx = self.tx.clone();
        // stdout을 끝까지 읽어 버려야 서버가 막히지 않는다
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Some((port, setup)) = parse_announce(&line) {
                    let _ = tx.send(Cmd::Announced(pid, port, setup));
                }
            }
        });
        self.shared.lock().unwrap().1 = token;
        self.run = Some(Running { child, stdin });
        self.set(State::Starting);
    }

    /// stdin을 닫고 10초 안에 끝나기를 기다린다. 안 끝나면 kill한다.
    fn stop(&mut self) {
        let Some(Running { mut child, stdin, .. }) = self.run.take() else { return };
        drop(stdin);
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        #[cfg(unix)]
        kill_process_group(child.id());
        let _ = child.kill();
        let _ = child.wait();
    }

    fn failed(&mut self, code: Option<i32>) {
        self.run = None;
        let now = Instant::now();
        match next_action(now, code, &mut self.fails) {
            Next::Restart(wait) => {
                self.restart_at = Some(now + wait);
                self.set(State::Starting);
            }
            Next::Stopped => self.set(State::Stopped),
            Next::Error => self.set(State::Error),
        }
    }
}

#[derive(Clone)]
pub struct Supervisor {
    tx: Sender<Cmd>,
    shared: Arc<Mutex<(State, String)>>,
}

impl Supervisor {
    pub fn send(&self, c: Cmd) {
        let _ = self.tx.send(c);
    }
    /// 현재 상태와 관리 토큰
    pub fn info(&self) -> (State, String) {
        self.shared.lock().unwrap().clone()
    }
}

/// 감시 스레드를 시작한다. 시작 명령은 바로 처리된다. on_quit은 자식을 끈 뒤 불린다.
pub fn start(on_change: impl Fn(State) + Send + 'static, on_quit: impl FnOnce() + Send + 'static) -> Supervisor {
    let (tx, rx) = channel();
    let shared = Arc::new(Mutex::new((State::Starting, String::new())));
    let mut w = Worker { tx: tx.clone(), shared: shared.clone(), on_change: Box::new(on_change), run: None, fails: Vec::new(), restart_at: None };
    let _ = tx.send(Cmd::Start);
    std::thread::spawn(move || loop {
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(Cmd::Start) => {
                if w.run.is_none() && w.restart_at.is_none() {
                    w.fails.clear();
                    w.spawn();
                }
            }
            Ok(Cmd::Stop) => {
                w.restart_at = None;
                w.stop();
                w.set(State::Stopped);
            }
            Ok(Cmd::Restart) => {
                w.restart_at = None;
                w.stop();
                w.fails.clear();
                w.spawn();
            }
            Ok(Cmd::Quit) => {
                w.stop();
                on_quit();
                return;
            }
            Ok(Cmd::Announced(pid, port, setup)) => {
                let starting = accepts_announce(w.shared.lock().unwrap().0);
                if starting && w.run.as_ref().is_some_and(|r| r.child.id() == pid) {
                    w.set(if setup { State::Setup(port) } else { State::Running(port) });
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }
        if let Some(r) = w.run.as_mut() {
            if let Ok(Some(status)) = r.child.try_wait() {
                // 코드 75는 서버가 서명을 확인한 설치 파일을 받아 두었다는 뜻이다(server/update/install.ts).
                // 서버의 자식으로 실행하면 설치 프로그램이 프로세스 트리째 꺼지므로 이 앱이 실행하고 먼저 끝난다.
                #[cfg(windows)]
                if status.code() == Some(EXIT_CODE_INSTALL) && run_installer() {
                    on_quit();
                    return;
                }
                w.failed(status.code());
            }
        }
        if w.restart_at.is_some_and(|t| Instant::now() >= t) {
            w.restart_at = None;
            w.spawn();
        }
    });
    Supervisor { tx, shared }
}

/// Unix에서 자식 서버가 만든 프로세스 그룹 전체에 SIGKILL을 보낸다(pid <= 0은 절대 보내지 않는다).
#[cfg(unix)]
fn kill_process_group(pid: u32) {
    let Ok(pgid) = i32::try_from(pid) else { return };
    if pgid <= 0 {
        return;
    }
    extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    const SIGKILL: i32 = 9;
    unsafe {
        let _ = kill(-pgid, SIGKILL);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn secs(t0: Instant, n: u64) -> Instant {
        t0 + Duration::from_secs(n)
    }

    #[test]
    fn 연달아_죽으면_대기가_늘다_다섯_번째에_오류() {
        let t0 = Instant::now();
        let mut f = Vec::new();
        for (i, w) in [1, 2, 4, 8].into_iter().enumerate() {
            assert_eq!(next_action(secs(t0, i as u64), Some(1), &mut f), Next::Restart(Duration::from_secs(w)));
        }
        assert_eq!(next_action(secs(t0, 4), None, &mut f), Next::Error);
    }
    #[test]
    fn 창_밖의_실패는_세지_않는다() {
        let t0 = Instant::now();
        let mut f = Vec::new();
        for i in 0..4 {
            next_action(secs(t0, i), Some(1), &mut f);
        }
        // 10분이 지난 뒤에는 옛 실패가 빠져 처음부터 다시 센다
        assert_eq!(next_action(secs(t0, 700), Some(1), &mut f), Next::Restart(Duration::from_secs(1)));
        assert_eq!(f.len(), 1);
    }
    #[test]
    fn 설치_파일은_기록된_해시와_같을_때만_통과한다() {
        let dir = std::env::temp_dir().join(format!("aether-hash-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("Aether-update.exe");
        std::fs::write(&exe, "abc").unwrap();
        let sum = dir.join("Aether-update.exe.sha256");
        assert!(!installer_hash_matches(&exe), "기록이 없으면 거절");
        std::fs::write(&sum, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\n").unwrap();
        assert!(installer_hash_matches(&exe), "해시가 같으면 통과");
        std::fs::write(&exe, "abd").unwrap();
        assert!(!installer_hash_matches(&exe), "파일이 바뀌면 거절");
        std::fs::write(&sum, "").unwrap();
        assert!(!installer_hash_matches(&exe), "빈 기록은 거절");
        let _ = std::fs::remove_dir_all(&dir);
    }
    #[test]
    fn 코드_0은_중지됨() {
        let mut f = Vec::new();
        assert_eq!(next_action(Instant::now(), Some(0), &mut f), Next::Stopped);
        assert!(f.is_empty());
    }
    #[test]
    fn 토큰은_64자이고_매번_다르며_0이_아니다() {
        let (a, b) = (new_token().unwrap(), new_token().unwrap());
        assert_eq!(a.len(), 64);
        assert_ne!(a, b);
        assert_ne!(a, "0".repeat(64));
    }
    #[test]
    fn 설치_프로그램_인자는_d가_맨_끝() {
        let a = installer_args(std::path::Path::new("C:\\Users\\Jane Doe\\AppData\\Local\\Programs\\Aether"));
        assert_eq!(a, "/S /UPDATE /D=C:\\Users\\Jane Doe\\AppData\\Local\\Programs\\Aether");
    }
    #[test]
    fn 알림_줄_해석() {
        assert_eq!(parse_announce("aether-listening 8787"), Some((8787, false)));
        assert_eq!(parse_announce("aether-listening 18990 setup"), Some((18990, true)));
        assert_eq!(parse_announce("aether-listening x"), None);
        assert_eq!(parse_announce("aether-listening 1 other"), None);
        assert_eq!(parse_announce("hello"), None);
        assert_eq!(parse_announce("aether-listening 0"), None);
        assert_eq!(parse_announce("aether-listening 70000"), None);
    }
    #[test]
    fn 포트_공지는_시작_중에만_받는다() {
        assert!(accepts_announce(State::Starting));
        for s in [State::Running(1), State::Setup(1), State::Stopped, State::Error] {
            assert!(!accepts_announce(s));
        }
    }
    #[cfg(not(windows))]
    #[test]
    fn 로그인_셸은_목록에_있는_절대경로만() {
        let list = "# 주석\n/bin/zsh\n/bin/bash\n";
        assert_eq!(trusted_shell(Some("/bin/bash"), list), "/bin/bash");
        assert_eq!(trusted_shell(Some("/tmp/evil"), list), "/bin/zsh");
        assert_eq!(trusted_shell(Some("bash"), list), "/bin/zsh");
        assert_eq!(trusted_shell(Some("# 주석"), list), "/bin/zsh");
        assert_eq!(trusted_shell(None, list), "/bin/zsh");
        assert_eq!(trusted_shell(Some("/bin/bash"), ""), "/bin/zsh");
    }
}
