# Security Policy / 보안 정책

## Security Model & Assumptions

Aether is a **single-owner, self-hosted hub** for controlling AI coding agents on your own computer. Because AI coding agents can edit files and execute shell commands on the host machine, Aether's security model relies on the following boundary:

- **Trusted host & private network:** Aether is designed for local loopback access (`127.0.0.1`) and private tailnet access via Tailscale. **Do not expose Aether directly to the public internet.**
- **Host-level execution:** Any authenticated user who can approve tool calls, open a terminal, or run project commands effectively has code execution privileges as the OS user running Aether. Treat Aether credentials and remote access toggles accordingly.
- **No Aether cloud or telemetry:** Conversations and state stay on your machine (SQLite). Prompts are sent only to the AI providers you configure.

## Defense in Depth

Even within a private network, Aether enforces multiple layers of protection:

- **Fail-closed network binding:** The server binds to `127.0.0.1` by default. Binding to a non-loopback address with `AETHER_AUTH_MODE=off` is rejected at startup.
- **Authentication & session revocation:**
  - `password` mode (default for packaged installers) uses `bcrypt` password hashes, short-lived access JWTs (15 minutes) paired with rotating refresh tokens (30 days), and optional passkeys (WebAuthn).
  - Issued device sessions are tracked server-side so individual devices can be revoked or signed out remotely; changing the password invalidates all existing tokens.
  - Brute-force protection locks login attempts for 15 minutes after 5 consecutive failures per peer or 30 failures globally within a 15-minute window.
  - `tailscale` mode verifies the peer's socket address via `tailscale whois` and optionally restricts access with `AETHER_ALLOWED_LOGINS`.
- **Browser & transport hardening:**
  - All `/api` routes enforce `helmet` security headers, `Cache-Control: no-store`, DNS rebinding protection (`Host` header allowlist), and cross-origin write blocking (`Origin` / `Sec-Fetch-Site` checks).
  - Compressed request bodies are rejected (`inflate: false`) and global JSON payloads are capped at `256kb` (with higher limits scoped only to authenticated media/terminal routes).
- **Short-lived re-authentication & remote kill switches:**
  - In `password` mode, high-impact actions require a fresh password/passkey confirmation valid for 5 minutes (`requireReauth`): opening the server terminal or session CLI terminal, running project shell commands, registering or removing custom ACP agents, Git push and PR creation, database backup restore and full export, remote access toggles, provider API key changes, and passkey/device management.
  - Remote access to interactive terminals and shell commands can be disabled independently via `AETHER_REMOTE_TERMINAL=0` and `AETHER_REMOTE_SHELL_COMMANDS=0` (restricting them to direct loopback connections).
  - Workspace access can be restricted to specific directories via `AETHER_ALLOWED_ROOTS`.
- **Secret isolation & filesystem boundaries:**
  - Configuration files (`.env`, `config.json`, `auth-password.json`), SQLite database files, and backups are written with owner-only permissions (`0600`; data directory `0700` on POSIX systems).
  - Server secrets (`AETHER_JWT_SECRET`, password hashes, push private keys, admin tokens) are stripped from environment variables before spawning AI agent child processes.
  - Sensitive home directories (such as `.ssh`, `.aws`, `.gnupg`, `.kube`, `.config`, and provider credential directories) are blocked from folder selection (resolved via `realpath`).
  - Tool inputs/outputs targeting sensitive files (`.env`, private keys, credentials, history files, etc.) are redacted in persisted transcripts and approval previews.
- **Update integrity verification:**
  - Packaged releases verify cryptographic signatures (`version.json.sig`) on `version.json` over HTTPS before parsing metadata, validate downloaded installer SHA-256 checksums, and re-verify code signatures on macOS during replacement.

## Hardening Checklist for Operators

- **Running from source:** `AETHER_AUTH_MODE` defaults to `off` for frictionless local development. Always enable `password` or `tailscale` authentication before allowing access from other devices.
- **Restrict remote shell access if unused:** `remoteTerminal` and `remoteShellCommands` default to enabled (`true`) for convenience over Tailscale. Set `AETHER_REMOTE_TERMINAL=0` and `AETHER_REMOTE_SHELL_COMMANDS=0` if you only want chat-based workflows from remote devices.
- **Scope project folders:** Set `AETHER_ALLOWED_ROOTS` (e.g. `~/projects`) to prevent browsing or opening sessions outside your workspace roots.
- **Use manual approval on untrusted code:** Set the session permission mode to `manual` when working in untrusted repositories so file edits and shell commands require explicit approval.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities in public GitHub issues.

Use GitHub's Private Vulnerability Reporting for this repository:

- <https://github.com/dhryu2/aether/security/advisories/new>

When reporting, please include:

1. A clear description of the vulnerability and its potential impact.
2. Step-by-step reproduction instructions or a minimal proof of concept.
3. The Aether version, OS, and authentication mode (`off`, `password`, or `tailscale`) tested.

We will acknowledge reports and coordinate remediation and disclosure before publishing details.

---

## 보안 모델과 전제

Aether는 내 컴퓨터의 AI 코딩 에이전트를 제어하는 **단일 소유자 셀프호스트 허브**입니다. AI 코딩 에이전트는 호스트 컴퓨터에서 파일을 고치고 셸 명령을 실행할 수 있으므로, Aether는 다음 경계를 전제로 설계되었습니다.

- **신뢰하는 호스트와 사설망 전제:** 로컬 루프백(`127.0.0.1`)과 Tailscale 같은 사설망 접속을 전제로 합니다. **Aether를 공용 인터넷에 직접 노출하지 마세요.**
- **호스트 수준 실행 권한:** 인증된 사용자가 도구를 승인하거나 터미널·프로젝트 명령을 실행하면 Aether를 띄운 OS 사용자 권한으로 코드가 실행됩니다. 로그인 자격과 원격 접속 스위치를 호스트 셸 권한에 준해 관리하세요.
- **외부 클라우드·텔레메트리 없음:** 대화 기록과 상태는 내 컴퓨터의 SQLite 파일에 보관되며, 프롬프트는 사용자가 설정한 AI 서비스로만 전달됩니다.

## 다층 방어선

사설망 안에서도 다음 방어 계층을 함께 적용합니다.

- **안전한 기본 바인딩:** 서버는 기본적으로 `127.0.0.1`에만 열립니다. `AETHER_AUTH_MODE=off` 상태로 루프백 이외 주소에 바인딩하려 하면 부팅을 거부합니다.
- **인증과 세션 폐기:**
  - `password` 모드(설치본 기본값)는 `bcrypt` 비밀번호 해시, 15분 단기 액세스 JWT와 30일 회전 리프레시 토큰, 패스키(WebAuthn)를 지원합니다.
  - 발급된 기기 세션을 서버가 추적해 개별 기기 원격 로그아웃이 가능하며, 비밀번호를 바꾸면 기존 모든 토큰이 무효화됩니다.
  - 무차별 대입 공격을 막기 위해 피어당 연속 5회 실패 또는 전체 15분 창 내 30회 실패 시 15분간 로그인을 잠급니다.
  - `tailscale` 모드는 소켓 주소를 `tailscale whois`로 확인하며, `AETHER_ALLOWED_LOGINS`로 허용 계정을 제한할 수 있습니다.
- **브라우저·전송 계층 보호:**
  - 모든 `/api` 경로 앞에서 `helmet` 보안 헤더, `Cache-Control: no-store`, DNS 리바인딩 방어(`Host` 허용 목록), 교차 출처 쓰기 차단(`Origin`·`Sec-Fetch-Site` 검사)을 적용합니다.
  - 압축된 요청 본문을 거절(`inflate: false`)하고 전역 JSON 본문 크기를 `256kb`로 제한합니다.
- **고위험 작업 5분 재인증과 원격 차단 스위치:**
  - `password` 모드에서는 서버 터미널·세션 터미널 열기, 프로젝트 명령 실행, 외부 ACP 에이전트 등록·삭제, Git 푸시·PR 생성, DB 백업 복원·전체 내보내기, 원격 접속 켜기·끄기, AI API 키 변경, 패스키·기기 관리에 5분 단기 비밀번호 재확인을 요구합니다.
  - 원격 터미널과 원격 셸 명령 실행은 `AETHER_REMOTE_TERMINAL=0`, `AETHER_REMOTE_SHELL_COMMANDS=0`으로 각각 끌 수 있습니다(로컬 루프백 직접 연결만 허용).
  - `AETHER_ALLOWED_ROOTS`로 접근 가능한 작업 폴더 범위를 제한할 수 있습니다.
- **시크릿 격리와 파일시스템 경계:**
  - 설정 파일(`.env`, `config.json`, `auth-password.json`), SQLite DB, 백업 파일은 소유자 전용 권한(`0600`, 데이터 폴더 `0700`)으로 저장합니다.
  - AI 자식 프로세스를 띄울 때 서버 시크릿(`AETHER_JWT_SECRET`, 비밀번호 해시, 푸시 개인키, 관리 토큰 등)을 환경 변수에서 제거합니다.
  - 홈의 민감 폴더(`.ssh`, `.aws`, `.gnupg`, `.kube`, `.config`, 각 AI 자격 증명 폴더 등)는 실제 경로(`realpath`) 기준으로 작업 폴더 선택을 차단합니다.
  - `.env`, 개인키, 자격 증명 파일 등 민감 경로를 다루는 도구 입출력은 대화 저장본과 승인 미리보기에서 가립니다.
- **업데이트 무결성 검증:**
  - 배포 설치본은 HTTPS로 받은 `version.json`의 암호화 서명(`version.json.sig`)을 해석 전에 먼저 검증하고, 내려받은 설치 파일의 SHA-256 해시를 대조하며, macOS에서는 앱 교체 시 코드 서명을 다시 검사합니다.

## 운영자 보안 권장 설정

- **소스에서 직접 실행할 때:** `AETHER_AUTH_MODE` 기본값이 `off`이므로 다른 기기에서 접속하기 전에 반드시 `password` 또는 `tailscale` 인증을 켜세요.
- **원격 셸을 쓰지 않는다면 잠그기:** `remoteTerminal`과 `remoteShellCommands`는 기본값이 켜짐(`true`)입니다. 원격 기기에서 채팅만 쓰고 싶다면 `AETHER_REMOTE_TERMINAL=0`과 `AETHER_REMOTE_SHELL_COMMANDS=0`을 설정하세요.
- **작업 폴더 범위 제한:** `AETHER_ALLOWED_ROOTS`(예: `~/projects`)를 지정해 작업 폴더 밖 탐색과 세션 생성을 막을 수 있습니다.
- **신뢰할 수 없는 저장소에서는 수동 승인:** 출처가 불분명한 코드를 다룰 때는 권한 모드를 `manual`로 두어 파일 수정과 명령 실행을 직접 확인하세요.

## 취약점 제보

보안 취약점은 공개 GitHub 이슈에 올리지 말고, 아래 비공개 취약점 제보(GitHub Security Advisories) 경로를 이용해 주세요.

- <https://github.com/dhryu2/aether/security/advisories/new>

제보 시 영향 범위, 재현 절차(또는 최소 재현 코드), 테스트한 Aether 버전·OS·인증 모드를 함께 알려 주시면 확인 후 수정 및 공개 일정을 조율하겠습니다.
