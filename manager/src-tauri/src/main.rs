//! Aether 메뉴 막대(윈도우는 알림 영역) 관리 앱. 창과 Dock 아이콘 없이 서버 자식 프로세스를 감시한다.
#![cfg_attr(windows, windows_subsystem = "windows")]
mod admin;
#[cfg(target_os = "macos")]
mod login_item;
mod supervisor;
mod text;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use supervisor::{config_dir, core_dir, Cmd, State, Supervisor};
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
#[cfg(windows)]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{AppHandle, RunEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};
use tauri_plugin_notification::NotificationExt;
use text::{tr, Action};

#[derive(Clone)]
struct Items {
    status: MenuItem<tauri::Wry>,
    open: MenuItem<tauri::Wry>,
    serve: CheckMenuItem<tauri::Wry>,
    restart: MenuItem<tauri::Wry>,
    toggle: MenuItem<tauri::Wry>,
    update: MenuItem<tauri::Wry>,
}

impl Items {
    /// 메뉴 항목 조작은 tauri가 메인 스레드로 넘겨 주므로 어느 스레드에서 불러도 된다.
    fn apply(&self, tray: &tauri::tray::TrayIcon, state: State, serving: bool) {
        let m = text::menu_model(state, serving);
        let _ = self.status.set_text(m.status);
        let _ = self.open.set_enabled(m.open);
        let _ = self.serve.set_enabled(m.serve);
        let _ = self.restart.set_enabled(m.restart);
        let _ = self.toggle.set_text(if m.start { tr("서버 시작", "Start Server") } else { tr("서버 중지…", "Stop Server…") });
        let warn = matches!(state, State::Stopped | State::Error);
        let png: &[u8] = if warn { TRAY_WARN } else { TRAY_OK };
        if let Ok(img) = Image::from_bytes(png) {
            let _ = tray.set_icon(Some(img));
            #[cfg(not(windows))]
            let _ = tray.set_icon_as_template(true);
        }
        // 윈도우는 메뉴 첫 줄을 열기 전에 상태를 보도록 툴팁에 글로 적는다
        #[cfg(windows)]
        let _ = tray.set_tooltip(Some(format!("Aether — {}", m.status)));
    }
}

// 맥은 단색 템플릿 아이콘, 윈도우는 컬러 앱 아이콘과 경고 점을 얹은 아이콘을 쓴다.
#[cfg(not(windows))]
const TRAY_OK: &[u8] = include_bytes!("../icons/tray-ok.png");
#[cfg(not(windows))]
const TRAY_WARN: &[u8] = include_bytes!("../icons/tray-warn.png");
#[cfg(windows)]
const TRAY_OK: &[u8] = include_bytes!("../icons/32x32.png");
#[cfg(windows)]
const TRAY_WARN: &[u8] = include_bytes!("../icons/tray-warn-win.png");

#[cfg(not(windows))]
fn open(target: &str) {
    let _ = std::process::Command::new("/usr/bin/open").arg(target).spawn();
}

/// 윈도우 폴더(%SystemRoot%, 없으면 C:\Windows). 실행 파일 이름만 넘기면 작업 폴더나 PATH의 같은 이름 파일이 먼저 실행될 수 있어 절대경로로 부른다.
#[cfg(windows)]
fn windows_dir() -> std::path::PathBuf {
    std::env::var_os("SystemRoot").filter(|r| !r.is_empty()).map(std::path::PathBuf::from).unwrap_or_else(|| "C:\\Windows".into())
}

/// 주소는 기본 브라우저로, 그 밖(폴더)은 탐색기로 연다.
#[cfg(windows)]
fn open(target: &str) {
    use std::os::windows::process::CommandExt;
    let mut cmd = if target.starts_with("http") {
        let mut c = std::process::Command::new(windows_dir().join("System32").join("rundll32.exe"));
        c.args(["url.dll,FileProtocolHandler", target]);
        c
    } else {
        let mut c = std::process::Command::new(windows_dir().join("explorer.exe")); // explorer.exe는 System32가 아니라 윈도우 폴더에 있다
        c.arg(target);
        c
    };
    let _ = cmd.creation_flags(0x0800_0000).spawn(); // CREATE_NO_WINDOW
}

/// 주소를 기본 브라우저로 연다.
fn open_web(state: State, token: &str) {
    if let Some(p) = port_of(state) {
        match state {
            State::Setup(_) => open(&format!("http://127.0.0.1:{p}/?setup={token}")),
            _ => open(&format!("http://127.0.0.1:{p}/")),
        }
    }
}

/// 이미 켜진 앱을 다시 열었을 때(macOS Reopen)의 행동.
#[cfg_attr(windows, allow(dead_code))]
#[derive(Clone, Copy, PartialEq, Debug)]
enum ReopenAction {
    OpenNow,
    Defer,
    Ignore,
}

/// 여는 조건은 메뉴 활성 표(text::menu_model)를 그대로 따른다.
/// 시작 중이거나 실행 직후 화면 제공 여부를 읽기 전이면 한 번만 기억했다가 준비된 뒤 연다.
#[cfg_attr(windows, allow(dead_code))]
fn reopen_action(state: State, serving: bool, screens_ready: bool) -> ReopenAction {
    match state {
        State::Setup(_) => ReopenAction::OpenNow,
        State::Starting => ReopenAction::Defer,
        State::Running(_) => {
            if !screens_ready {
                ReopenAction::Defer
            } else if text::menu_model(state, serving).open {
                ReopenAction::OpenNow
            } else {
                ReopenAction::Ignore
            }
        }
        State::Stopped | State::Error => ReopenAction::Ignore,
    }
}

/// 윈도우 바로가기(Aether.url)에서 로컬 Aether 주소만 안전하게 뽑는다.
/// 127.0.0.1 루프백의 `/` 또는 `/?setup=<16진수>`만 허용한다.
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_shortcut_url(text: &str) -> Option<String> {
    let raw = text
        .lines()
        .find_map(|l| l.trim().strip_prefix("URL="))?
        .trim();
    let rest = raw.strip_prefix("http://127.0.0.1:")?;
    let (port_str, tail) = rest.split_once('/')?;
    let port: u16 = port_str.parse().ok()?;
    if port == 0 {
        return None;
    }
    if tail.is_empty() {
        return Some(format!("http://127.0.0.1:{port}/"));
    }
    if let Some(tok) = tail.strip_prefix("?setup=") {
        if !tok.is_empty() && tok.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Some(format!("http://127.0.0.1:{port}/?setup={tok}"));
        }
    }
    None
}

// 미확인: 널리 쓰이는 값이나 이 맥에서 열어 보지 않았다.
const URL_FULL_DISK: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles";
const URL_SCREEN_REC: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

fn port_of(s: State) -> Option<u16> {
    match s {
        State::Running(p) | State::Setup(p) => Some(p),
        _ => None,
    }
}

/// 앱 교체 스크립트에 넘길 환경. 허용 목록만 넘겨, 이 앱이 물려받은 시험용 재정의 변수(AETHER_UPDATE_* 등)나 PATH가 운영 앱 교체에 섞이지 않게 한다.
fn update_script_env(get: impl Fn(&str) -> Option<std::ffi::OsString>, base: &std::path::Path) -> Vec<(&'static str, std::ffi::OsString)> {
    let mut v: Vec<(&'static str, std::ffi::OsString)> = ["HOME", "USER", "LOGNAME", "TMPDIR", "LANG"].into_iter().filter_map(|k| get(k).map(|x| (k, x))).collect();
    v.push(("PATH", "/usr/bin:/bin:/usr/sbin:/sbin".into()));
    v.push(("AETHER_APP_BASE", base.into()));
    v
}

/// 서버가 실행 중이면 세션 수를 물어 확인 창을 띄운다. 진행해도 되면 true.
/// 메인 스레드 밖에서만 부른다(blocking_show).
fn confirm(app: &AppHandle, sup: &Supervisor, a: Action) -> bool {
    let (state, token) = sup.info();
    // 첫 설정 서버에는 관리 API도 세션도 없다. 실행 중일 때만 묻는다.
    let State::Running(port) = state else { return true };
    let sessions = admin::running_sessions(port, &token).ok();
    if sessions == Some(0) {
        return true;
    }
    let (title, body, ok, cancel) = text::confirm(a, sessions);
    app.dialog().message(body).title(title).buttons(MessageDialogButtons::OkCancelCustom(ok, cancel)).blocking_show()
}

/// "작업 끝나면 적용" 예약. 취소와 적용이 겹치면 잠금을 먼저 잡은 쪽만 이긴다.
#[derive(Default)]
struct Reservation {
    seq: u64,
    active: Option<u64>,
}

impl Reservation {
    /// 새 예약 번호. 이미 예약 중이면 None.
    fn reserve(&mut self) -> Option<u64> {
        if self.active.is_some() {
            return None;
        }
        self.seq += 1;
        self.active = Some(self.seq);
        self.active
    }
    /// 예약을 취소했으면 true.
    fn cancel(&mut self) -> bool {
        self.active.take().is_some()
    }
    fn holds(&self, id: u64) -> bool {
        self.active == Some(id)
    }
    /// 그 예약이 아직 살아 있으면 가져간다. true를 받은 쪽만 적용한다.
    fn take(&mut self, id: u64) -> bool {
        let ok = self.holds(id);
        if ok {
            self.active = None;
        }
        ok
    }
}

const IDLE_POLL: std::time::Duration = std::time::Duration::from_secs(5);

/// 대기 폴더의 새 앱으로 교체한다. 교체 스크립트는 새 세션으로 떨어져 나가 앱이 종료돼도 끝까지 돈다.
fn apply_update(app: &AppHandle) {
    let script = std::env::current_exe().unwrap_or_default().with_file_name("../Resources/apply-update.sh");
    if std::process::Command::new("/bin/bash").arg(script).arg("--detach").env_clear().envs(update_script_env(|k| std::env::var_os(k), &config_dir())).spawn().is_err() {
        let (title, body) = text::update_failed();
        app.dialog().message(body).title(title).blocking_show();
    }
}

/// 작업 중인 세션이 없어질 때까지 기다렸다가 적용한다. 세션 수를 읽지 못하면 0으로 치지 않고 계속 기다린다.
fn wait_and_apply(app: &AppHandle, sup: &Supervisor, item: &MenuItem<tauri::Wry>, reservation: &Mutex<Reservation>, id: u64) {
    loop {
        std::thread::sleep(IDLE_POLL);
        if !reservation.lock().unwrap().holds(id) {
            return;
        }
        let (state, token) = sup.info();
        let idle = match state {
            State::Running(port) => admin::running_sessions(port, &token) == Ok(0),
            State::Starting => false,
            // 서버가 꺼져 있거나 첫 설정 중이면 끊길 세션이 없다(confirm과 같은 기준).
            _ => true,
        };
        if idle {
            break;
        }
    }
    if !reservation.lock().unwrap().take(id) {
        return;
    }
    let _ = item.set_text(text::update_item(false));
    // 그 사이 다른 경로가 이미 적용했으면 대기 앱이 없다.
    if config_dir().join("update/Aether.app").is_dir() {
        apply_update(app);
    }
}

/// 설정 폴더 config.json의 dataDir 아래 logs. 없으면 <설정 폴더>/data/logs, 그 폴더도 없으면 설정 폴더.
pub(crate) fn log_dir() -> std::path::PathBuf {
    let cfg = config_dir();
    let data = std::fs::read_to_string(cfg.join("config.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v["dataDir"].as_str().map(str::to_owned))
        .map(|d| match d.strip_prefix("~/") {
            Some(rest) => {
                let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).unwrap_or_default();
                std::path::PathBuf::from(home).join(rest)
            }
            None => d.into(),
        })
        .unwrap_or_else(|| cfg.join("data"));
    let logs = data.join("logs");
    if logs.is_dir() { logs } else { cfg }
}

fn main() {
    // 윈도우는 같은 사용자 세션에 하나만 띄운다. 이미 떠 있으면 저장된 로컬 주소로 브라우저를 열고 끝낸다.
    #[cfg(windows)]
    let _single = {
        let _ = std::fs::create_dir_all(config_dir());
        let f = std::fs::OpenOptions::new().create(true).write(true).truncate(false).open(config_dir().join("manager.lock"));
        if let Ok(f) = &f {
            if matches!(f.try_lock(), Err(std::fs::TryLockError::WouldBlock)) {
                if let Some(url) = std::fs::read_to_string(config_dir().join("Aether.url"))
                    .ok()
                    .and_then(|s| parse_shortcut_url(&s))
                {
                    open(&url);
                }
                return;
            }
        }
        f
    };
    let serving = Arc::new(AtomicBool::new(false));
    let screens_ready = Arc::new(AtomicBool::new(false));
    let pending_open = Arc::new(AtomicBool::new(false));
    let sup_cell: Arc<std::sync::OnceLock<Supervisor>> = Arc::new(std::sync::OnceLock::new());
    let (sv_setup, sr_setup, po_setup, sup_setup) = (serving.clone(), screens_ready.clone(), pending_open.clone(), sup_cell.clone());
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(move |app| {
            let serving = sv_setup;
            let screens_ready = sr_setup;
            let pending_open = po_setup;
            let sup_cell = sup_setup;
            let h = app.handle();
            let items = Items {
                status: MenuItem::with_id(h, "status", tr("시작 중…", "Starting…"), false, None::<&str>)?,
                open: MenuItem::with_id(h, "open", tr("웹 화면 열기", "Open Web UI"), false, None::<&str>)?,
                serve: CheckMenuItem::with_id(h, "serve", tr("웹 화면 제공", "Serve Web UI"), false, false, None::<&str>)?,
                restart: MenuItem::with_id(h, "restart", tr("서버 재시작…", "Restart Server…"), false, None::<&str>)?,
                toggle: MenuItem::with_id(h, "toggle", tr("서버 중지…", "Stop Server…"), true, None::<&str>)?,
                update: MenuItem::with_id(h, "update", text::update_item(false), true, None::<&str>)?,
            };
            let logs = MenuItem::with_id(h, "logs", tr("로그 폴더 열기", "Open Logs Folder"), true, None::<&str>)?;
            #[cfg(not(windows))]
            let perms = MenuItem::with_id(h, "perms", tr("권한 설정…", "Permissions…"), true, None::<&str>)?;
            let quit = MenuItem::with_id(h, "quit", tr("Aether 종료…", "Quit Aether…"), true, None::<&str>)?;
            let sep = || PredefinedMenuItem::separator(h);
            // 윈도우에는 앱 교체 스크립트(맥)와 macOS 개인정보 보호 설정이 없다. 업데이트는 서버가 설치 파일로 한다.
            #[cfg(not(windows))]
            let menu = Menu::with_items(h, &[
                &items.status, &sep()?, &items.open, &items.serve, &sep()?,
                &items.restart, &items.toggle, &items.update, &sep()?, &logs, &perms, &sep()?, &quit,
            ])?;
            #[cfg(windows)]
            let menu = Menu::with_items(h, &[
                &items.status, &sep()?, &items.open, &items.serve, &sep()?,
                &items.restart, &items.toggle, &sep()?, &logs, &sep()?, &quit,
            ])?;
            #[allow(unused_mut)]
            let mut builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Aether")
                .icon(Image::from_bytes(TRAY_OK)?);
            #[cfg(not(windows))]
            {
                builder = builder.icon_as_template(true);
            }
            // 윈도우: 왼쪽 클릭은 웹 화면 열기, 오른쪽 클릭이 메뉴
            #[cfg(windows)]
            {
                builder = builder.show_menu_on_left_click(false);
            }
            let tray = builder.build(h)?;

            // 감시 스레드는 on_change를 만들 때 아직 없는 Supervisor가 필요 없다. 상태만 받는다.
            let (it, tr2, sv, sr, po, hh) = (items.clone(), tray.clone(), serving.clone(), screens_ready.clone(), pending_open.clone(), h.clone());
            let cell = sup_cell.clone();
            let notify = hh.clone();
            let on_change = move |s: State| {
                if s == State::Error {
                    let (title, body) = text::server_down();
                    let _ = notify.notification().builder().title(title).body(body).show();
                }
                sr.store(false, Ordering::Relaxed);
                // 첫 설정에서는 서버가 이미 브라우저를 열고, 중지·오류에서는 열 곳이 없으므로 예약 열기를 비운다.
                if matches!(s, State::Setup(_) | State::Stopped | State::Error) {
                    po.store(false, Ordering::Relaxed);
                }
                it.apply(&tr2, s, sv.load(Ordering::Relaxed));
                if let (State::Running(port), Some(sup)) = (s, cell.get()) {
                    // 실행 중에 들어갈 때 현재 제공 여부를 읽어 체크를 맞춘다
                    let (it, tr2, sv, sr, po, sup) = (it.clone(), tr2.clone(), sv.clone(), sr.clone(), po.clone(), sup.clone());
                    std::thread::spawn(move || {
                        let (_, token) = sup.info();
                        if let Ok(list) = admin::get_screens(port, &token) {
                            let on = list.iter().any(|s| s["prefix"] == "/");
                            sv.store(on, Ordering::Relaxed);
                            // 조회하는 사이에 서버가 중지·오류로 바뀌었으면 실행 중 상태로 되덮지 않는다.
                            if sup.info().0 == State::Running(port) {
                                sr.store(true, Ordering::Release);
                                let _ = it.serve.set_checked(on);
                                it.apply(&tr2, State::Running(port), on);
                                if po.swap(false, Ordering::AcqRel) && on {
                                    open_web(State::Running(port), &token);
                                }
                            } else {
                                po.store(false, Ordering::Relaxed);
                            }
                        } else {
                            po.store(false, Ordering::Relaxed);
                        }
                    });
                }
            };
            let app_quit = hh.clone();
            let sup = supervisor::start(on_change, move || app_quit.exit(0));
            let _ = sup_cell.set(sup.clone());

            #[cfg(windows)]
            {
                let (sup, open_item) = (sup.clone(), items.open.clone());
                tray.on_tray_icon_event(move |_, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                        let (state, token) = sup.info();
                        if open_item.is_enabled().unwrap_or(false) {
                            open_web(state, &token);
                        }
                    }
                });
            }

            let reservation: Arc<Mutex<Reservation>> = Default::default();
            let (items, sv) = (items.clone(), serving.clone());
            let h2 = h.clone();
            app.on_menu_event(move |_, ev| {
                let (app, sup, items, sv) = (h2.clone(), sup.clone(), items.clone(), sv.clone());
                let reservation = reservation.clone();
                let id = ev.id().as_ref().to_owned();
                // 확인 창과 관리 호출이 메뉴(메인 스레드)를 막지 않게 따로 돌린다
                std::thread::spawn(move || {
                    let (state, token) = sup.info();
                    match id.as_str() {
                        "open" => open_web(state, &token),
                        "serve" => {
                            // 눌린 항목은 muda가 이미 토글했으므로 지금 값이 원하는 값이다
                            let Some(port) = port_of(state) else { return };
                            let want = items.serve.is_checked().unwrap_or(false);
                            let dir = format!("{}/web/dist", core_dir().display());
                            let list = if want { vec![serde_json::json!({"prefix": "/", "dir": dir})] } else { vec![] };
                            if admin::put_screens(port, &token, list).is_ok() {
                                sv.store(want, Ordering::Relaxed);
                                let _ = items.open.set_enabled(want || matches!(state, State::Setup(_)));
                            } else {
                                let _ = items.serve.set_checked(!want);
                            }
                        }
                        "restart" => {
                            if confirm(&app, &sup, Action::Restart) {
                                sup.send(Cmd::Restart);
                            }
                        }
                        "update" => {
                            if reservation.lock().unwrap().cancel() {
                                let _ = items.update.set_text(text::update_item(false));
                                return;
                            }
                            if !config_dir().join("update/Aether.app").is_dir() {
                                let (title, body) = text::no_update();
                                app.dialog().message(body).title(title).blocking_show();
                                return;
                            }
                            let sessions = match state {
                                State::Running(port) => admin::running_sessions(port, &token).ok(),
                                _ => Some(0),
                            };
                            if sessions == Some(0) {
                                apply_update(&app);
                                return;
                            }
                            let (title, body, later, now, cancel) = text::confirm_update(sessions);
                            let r = app.dialog().message(body).title(title)
                                .buttons(MessageDialogButtons::YesNoCancelCustom(later.into(), now.into(), cancel.into()))
                                .blocking_show_with_result();
                            let MessageDialogResult::Custom(picked) = r else { return };
                            if picked == now {
                                // 창이 떠 있는 동안 다른 클릭으로 예약됐을 수 있다.
                                reservation.lock().unwrap().cancel();
                                let _ = items.update.set_text(text::update_item(false));
                                apply_update(&app);
                            } else if picked == later {
                                let id = reservation.lock().unwrap().reserve();
                                if let Some(id) = id {
                                    let _ = items.update.set_text(text::update_item(true));
                                    wait_and_apply(&app, &sup, &items.update, &reservation, id);
                                }
                            }
                        }
                        "toggle" => match state {
                            State::Stopped | State::Error => sup.send(Cmd::Start),
                            _ => {
                                if confirm(&app, &sup, Action::Stop) {
                                    sup.send(Cmd::Stop);
                                }
                            }
                        },
                        "logs" => open(&log_dir().to_string_lossy()),
                        "perms" => {
                            let (title, body, disk, screen, close) = text::permissions();
                            let r = app.dialog().message(body).title(title)
                                .buttons(MessageDialogButtons::YesNoCancelCustom(disk.into(), screen.into(), close.into()))
                                .blocking_show_with_result();
                            if let MessageDialogResult::Custom(l) = r {
                                if l == disk { open(URL_FULL_DISK) } else if l == screen { open(URL_SCREEN_REC) }
                            }
                        }
                        "quit" => {
                            if confirm(&app, &sup, Action::Quit) {
                                sup.send(Cmd::Quit);
                            }
                        }
                        _ => {}
                    }
                });
            });

            #[cfg(target_os = "macos")]
            login_item::register_once();
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("앱을 만들지 못했습니다");
    // 창이 없어도 앱은 계속 돈다. 종료는 메뉴의 종료(app.exit)만 쓴다.
    #[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
    app.run(move |_, ev| match ev {
        RunEvent::ExitRequested { api, code: None, .. } => {
            api.prevent_exit();
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            if let Some(sup) = sup_cell.get() {
                let (state, token) = sup.info();
                match reopen_action(state, serving.load(Ordering::Relaxed), screens_ready.load(Ordering::Acquire)) {
                    ReopenAction::OpenNow => {
                        pending_open.store(false, Ordering::Relaxed);
                        open_web(state, &token);
                    }
                    ReopenAction::Defer => {
                        pending_open.store(true, Ordering::Release);
                    }
                    ReopenAction::Ignore => {}
                }
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 예약은_하나이고_취소하면_적용되지_않는다() {
        let mut r = Reservation::default();
        let id = r.reserve().unwrap();
        assert_eq!(r.reserve(), None);
        assert!(r.cancel());
        assert!(!r.take(id));
        let next = r.reserve().unwrap();
        assert!(!r.take(id)); // 취소한 예약의 대기 스레드는 새 예약을 가져가지 못한다
        assert!(r.take(next));
        assert!(!r.cancel());
    }

    #[test]
    fn 교체_스크립트_환경은_허용_목록만() {
        let src = |k: &str| match k {
            "HOME" => Some("/home/u".into()),
            "AETHER_UPDATE_SKIP_VERIFY" | "AETHER_UPDATE_APP" | "PATH" | "DYLD_INSERT_LIBRARIES" => Some("x".into()),
            _ => None,
        };
        let env = update_script_env(src, std::path::Path::new("/conf"));
        let names: Vec<&str> = env.iter().map(|(k, _)| *k).collect();
        assert_eq!(names, ["HOME", "PATH", "AETHER_APP_BASE"]);
        assert_eq!(env[1].1, "/usr/bin:/bin:/usr/sbin:/sbin");
        assert_eq!(env[2].1, "/conf");
    }

    #[test]
    fn 재실행_행동_표() {
        assert_eq!(reopen_action(State::Setup(8787), false, false), ReopenAction::OpenNow);
        assert_eq!(reopen_action(State::Starting, false, false), ReopenAction::Defer);
        assert_eq!(reopen_action(State::Running(8787), false, false), ReopenAction::Defer);
        assert_eq!(reopen_action(State::Running(8787), true, true), ReopenAction::OpenNow);
        assert_eq!(reopen_action(State::Running(8787), false, true), ReopenAction::Ignore);
        assert_eq!(reopen_action(State::Stopped, true, true), ReopenAction::Ignore);
        assert_eq!(reopen_action(State::Error, true, true), ReopenAction::Ignore);
    }

    #[test]
    fn 바로가기_주소는_로컬_루프백만_허용한다() {
        assert_eq!(parse_shortcut_url("[InternetShortcut]\r\nURL=http://127.0.0.1:8787/\r\n").as_deref(), Some("http://127.0.0.1:8787/"));
        assert_eq!(parse_shortcut_url("[InternetShortcut]\nURL=http://127.0.0.1:18990/?setup=a1b2c3\n").as_deref(), Some("http://127.0.0.1:18990/?setup=a1b2c3"));
        assert_eq!(parse_shortcut_url("URL=https://example.com/"), None);
        assert_eq!(parse_shortcut_url("URL=http://127.0.0.1:0/"), None);
        assert_eq!(parse_shortcut_url("URL=http://127.0.0.1:8787/other"), None);
        assert_eq!(parse_shortcut_url("URL=http://127.0.0.1:8787/?setup=zz"), None);
        assert_eq!(parse_shortcut_url("URL=file:///C:/Windows/cmd.exe"), None);
    }
}
