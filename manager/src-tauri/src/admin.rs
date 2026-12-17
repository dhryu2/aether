//! 서버 관리 API 호출. 제한 시간 2초이며 호출하는 쪽이 별도 스레드에서 부른다.
use serde_json::{json, Value};
use std::time::Duration;

fn agent() -> ureq::Agent {
    // 관리 토큰이 든 요청이므로 리다이렉트는 따라가지 않는다.
    ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(2))).max_redirects(0).build().into()
}

fn get(port: u16, token: &str, path: &str) -> Result<Value, String> {
    let mut r = agent()
        .get(format!("http://127.0.0.1:{port}/api/admin/{path}"))
        .header("Authorization", format!("Bearer {token}"))
        .call()
        .map_err(|e| e.to_string())?;
    // 응답 크기 상한: 화면 목록과 상태는 작은 JSON이다.
    let body = r.body_mut().with_config().limit(1 << 20).read_to_string().map_err(|e| e.to_string())?;
    serde_json::from_str(&body).map_err(|e| e.to_string())
}

pub fn get_screens(port: u16, token: &str) -> Result<Vec<Value>, String> {
    Ok(get(port, token, "screens")?["screens"].as_array().cloned().unwrap_or_default())
}

pub fn put_screens(port: u16, token: &str, screens: Vec<Value>) -> Result<(), String> {
    agent()
        .put(format!("http://127.0.0.1:{port}/api/admin/screens"))
        .header("Authorization", format!("Bearer {token}"))
        .header("Content-Type", "application/json")
        .send(json!({ "screens": screens }).to_string())
        .map_err(|e| e.to_string())
        .and_then(|r| if r.status().is_success() { Ok(()) } else { Err(format!("HTTP {}", r.status())) })
}

pub fn running_sessions(port: u16, token: &str) -> Result<u64, String> {
    get(port, token, "status")?["runningSessions"].as_u64().ok_or_else(|| "형식 오류".into())
}
