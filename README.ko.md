<p align="center">
  <img src="deploy/readme/chamding.png" alt="" width="116">
</p>

<h1 align="center">Aether</h1>

<p align="center">
  <strong>터미널 대신 채팅으로 다루는 AI 에이전트</strong>
</p>

<p align="center">
  <a href="README.md">English</a> · 한국어
</p>

<p align="center">
  <a href="https://github.com/dhryu2/aether/actions/workflows/ci.yml"><img src="https://github.com/dhryu2/aether/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-18181b" alt="Apache 2.0 라이선스"></a>
  <img src="https://img.shields.io/badge/macOS-Apple%20Silicon-bd3e18" alt="macOS Apple Silicon">
  <img src="https://img.shields.io/badge/Windows-64--bit-bd3e18" alt="Windows 64비트">
  <img src="https://img.shields.io/badge/Node.js-24-18181b" alt="Node.js 24">
</p>

<p align="center">
  <a href="https://aether.dhryu.dev"><strong>웹사이트</strong></a> · <a href="https://aether.dhryu.dev/#install"><strong>macOS · Windows 다운로드</strong></a> · <a href="https://github.com/dhryu2/aether/releases"><strong>릴리스</strong></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="deploy/readme/hero-ko-dark.png">
    <img src="deploy/readme/hero-ko-light.png" alt="Aether 화면. 왼쪽 목록에 승인을 기다리는 작업이 보이고, 오른쪽 대화에 파일 수정 승인 카드가 떠 있다." width="100%">
  </picture>
</p>

Aether는 내 컴퓨터에 가볍게 올려 두고 쓰는 AI 코딩 에이전트용 셀프호스트 채팅·터미널 허브입니다. 무거운 Electron 창을 띄우거나 터미널 창 여러 개를 오가는 대신, 작은 백그라운드 서버를 켜 두고 구조화된 채팅 화면(또는 독립 웹 앱 창)에서 작업과 코드 검토를 처리하며 필요할 때는 클릭 한 번으로 실제 CLI 터미널로 전환합니다.

**왜 Aether인가요?**

- **Electron 없는 가벼운 상시 서버** — 메뉴 막대·트레이 앱이나 리눅스 `systemd`로 가볍게 돌며, 브라우저 탭을 닫아도 대기 메시지를 순서대로 이어서 처리합니다.
- **채팅 화면과 실제 CLI 터미널 1클릭 왕복** — 승인 카드, 질문지, 변경 줄 코멘트는 채팅에서 깔끔하게 처리하고, 직접 조작이 필요할 때는 실행 중인 세션을 그대로 터미널로 열어 다룹니다.
- **여러 AI를 한곳에서 중립적으로** — Claude Code, Codex, Grok, Antigravity, Ollama와 ACP 호환 에이전트를 나란히 쓰고, 한도에 막히면 내가 내린 결정까지 담아 다른 AI로 바로 넘깁니다.
- **로컬 우선 · 사용 통계(텔레메트리) 없음** — 별도 계정이나 통계 수집 없이 모든 기록을 내 컴퓨터의 SQLite 파일 하나에 보관하며, 백업·복원과 전체 JSON 내보내기를 지원합니다.

## 특징

- **터미널 대신 채팅 화면, 필요할 땐 바로 터미널로** — AI가 읽은 파일과 실행한 명령이 카드로 표시됩니다. 직접 CLI를 다뤄야 할 때는 터미널 화면으로 전환했다가 언제든 채팅으로 돌아올 수 있습니다.
- **바뀐 내용을 줄 단위로 확인** — 답변 한 번에서 바뀐 것이 있으면 바뀐 파일, 실패한 명령, 남은 할 일을 한 줄로 모아 보여 줍니다(턴 영수증). 펼쳐서 코드 줄에 바로 코멘트를 달고 AI에게 되돌려 보낼 수 있습니다.
- **대화 옆의 프로젝트 패널** — 브랜치 전환, 커밋, push, PR 생성(GitHub CLI 필요)을 하고, 실패한 CI 로그를 AI에게 넘깁니다. 파일 트리에서 코드를 열어 보고, 프로젝트 명령을 실행해 출력을 실시간으로 보며(최대 30분), 메모와 체크리스트를 AI와 함께 씁니다.
- **계정 없이 내 컴퓨터에서** — Aether에는 회원가입이 없고(사용하는 AI 도구의 로그인은 필요합니다), 대화 기록은 내 컴퓨터에 저장되며 설정 화면에서 백업과 복원도 할 수 있습니다.
- **사용 통계를 보내지 않음** — Aether는 사용 통계(텔레메트리)를 외부로 보내지 않습니다. 대화는 내가 선택한 AI 서비스로 전달되고, 그 데이터는 해당 서비스의 정책을 따릅니다. 그 밖의 외부 요청은 있을 수 있습니다. 배포된 설치본은 새 버전을 확인하려고 다운로드 사이트에 접속하고, 푸시 알림과 음성 입력은 브라우저의 서비스를 거치며, 웹훅·ntfy 알림은 내가 정한 곳으로 갑니다. 어떤 연결이 켜져 있는지는 설정에서 확인하고, 전체 대화는 JSON으로 내보낼 수 있습니다.
- **얼마나 기다렸는지 목록에서** — 어떤 작업이 얼마나 오래 내 답을 기다리는지 목록에서 바로 확인할 수 있고, 모바일에서는 「기다림」 받은편지함으로 모아 볼 수 있습니다. 실기기처럼 AI가 직접 볼 수 없는 확인은 확인 카드로 물어봅니다.
- **여러 AI를 한 화면에서** — 작업마다 AI를 고르고 여러 작업을 나란히 열어 둘 수 있습니다. 사용 한도에 막히면 내가 내린 결정까지 담아 다른 AI에게 바로 넘깁니다.
- **따로 떼어 낸 작업 복사본** — Git 프로젝트를 복사본(git worktree)으로 떼어 작업을 맡깁니다. 시작 브랜치를 고르고, 내가 승인한 준비·정리 스크립트를 실행합니다. 두 복사본이 같은 파일을 고치면 미리 알려 주고, 결과는 원래 폴더에 합칩니다.
- **자리를 비워도 이어지게** — AI가 일하는 중에 적은 메시지는 서버에 저장해, 화면을 닫아도 순서대로 보냅니다. 대화를 파일까지 함께 되돌릴 수 있고, 웹훅이나 ntfy로 알림을 받을 수 있습니다.

## <img src="deploy/readme/chamding-happy.png" alt="" height="32" align="top"> 스크린샷

<table>
<tr>
<td width="42%" valign="middle">

### 답할 일은 카드로

AI가 질문하거나 승인을 요청하면 대화 안에 카드가 뜹니다. 고르거나 직접 입력해서 그 자리에서 답하면 됩니다.

</td>
<td width="58%"><picture><source media="(prefers-color-scheme: dark)" srcset="deploy/readme/question-ko-dark.png"><img src="deploy/readme/question-ko-light.png" alt="테스트 범위를 묻는 질문 카드" width="100%"></picture></td>
</tr>
<tr>
<td colspan="2">

### 여러 AI를 나란히

서로 다른 AI에게 맡긴 작업을 나란히 열어 두고 함께 볼 수 있습니다.

<picture><source media="(prefers-color-scheme: dark)" srcset="deploy/readme/split-ko-dark.png"><img src="deploy/readme/split-ko-light.png" alt="두 작업을 나란히 연 화면. 왼쪽은 승인을 기다리고 오른쪽은 작업 중이다." width="100%"></picture>

</td>
</tr>
<tr>
<td colspan="2">

### 대화 옆에서 프로젝트 확인

데스크톱 오른쪽에 프로젝트 패널을 열면 대화를 보면서 변경 내용에 줄 코멘트를 달고, 커밋·push·PR 생성을 하고, 코드를 열어 보고, 명령을 실행하고, 메모를 정리할 수 있습니다.

<picture><source media="(prefers-color-scheme: dark)" srcset="deploy/readme/review-ko-dark.png"><img src="deploy/readme/review-ko-light.png" alt="데스크톱 3열 화면. 오른쪽 프로젝트 패널에 브랜치와 PR, 줄 코멘트를 단 파일 변경 내용이 보인다." width="100%"></picture>

</td>
</tr>
<tr>
<td colspan="2">

### 필요할 땐 터미널 화면으로 바로 전환

대화 중인 세션을 AI CLI 터미널 화면으로 전환해 직접 조작하고, 끝나면 다시 구조화된 채팅 화면으로 돌아올 수 있습니다. 설정 > 서버 정보나 로그인 안내에서는 서버 컴퓨터의 기본 셸(서버 터미널)도 바로 열 수 있습니다. 폰 화면에서는 특수 키 줄과 터치 스크롤을 지원합니다.

<picture><source media="(prefers-color-scheme: dark)" srcset="deploy/readme/terminal-ko-dark.png"><img src="deploy/readme/terminal-ko-light.png" alt="Aether 세션에서 바로 전환한 AI CLI 터미널 화면" width="100%"></picture>

</td>
</tr>
<tr>
<td width="42%" align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="deploy/readme/phone-ko-dark.png"><img src="deploy/readme/phone-ko-light.png" alt="폰 브라우저에서 본 승인 카드" width="280"></picture></td>
<td width="58%" valign="middle">

### 폰에서도 같은 화면

기본 설정에서는 설치한 컴퓨터에서만 열립니다. 컴퓨터와 폰에 Tailscale을 설치해 같은 계정으로 로그인한 뒤, 설정 > 서버 정보의 「폰에서 쓰기」를 켜면 폰 브라우저에서도 같은 화면을 쓸 수 있습니다. 스와이프 전환, 「기다림」 받은편지함, 모바일 터미널 특수 키 줄도 함께 지원합니다. 컴퓨터가 잠들면 폰에서 열리지 않으니 전원 설정에서 자동 잠자기를 꺼 두세요.

</td>
</tr>
</table>

이 문서의 화면에 나오는 프로젝트와 대화는 설명을 위해 지어낸 예시입니다.

## 지원하는 AI 도구

Aether에는 AI 도구가 포함되어 있지 않습니다. 아래 중 쓸 도구를 먼저 설치하고 각 도구의 터미널 프로그램에서 직접 로그인하세요. Aether는 구독 로그인을 대신 처리하거나 중계하지 않습니다. 각 서비스의 이용 약관은 사용자가 직접 확인해야 합니다.

- Claude Code
- Codex
- Grok
- Antigravity
- Ollama

ACP(Agent Client Protocol)를 지원하는 다른 에이전트는 설정에서 등록하면 재시작 없이 쓸 수 있습니다.

## <img src="deploy/readme/chamding.png" alt="" height="32" align="top"> 시작하기

### 앱 설치

<https://aether.dhryu.dev>에서 사용 중인 운영체제용 설치 파일을 다운로드하세요.

- **macOS (Apple Silicon):** `.dmg` 파일을 열어 Aether를 응용 프로그램 폴더로 끌어 넣습니다. 처음 열 때 서명되지 않은 앱이라는 경고가 뜨면 시스템 설정 > 개인정보 보호 및 보안에서 「그래도 열기」를 누릅니다. 그래도 열리지 않을 때는 공식 사이트에서 받아 다운로드 페이지의 SHA256을 확인한 파일에 한해 터미널에서 아래 명령으로 격리 표시를 풀 수 있습니다.

  ```bash
  xattr -rd com.apple.quarantine /Applications/Aether.app
  ```
- **Windows (64비트):** `.exe` 설치 파일을 실행합니다(관리자 권한 불필요). 파란색 보안 경고 창이 뜨면 「추가 정보」를 누른 뒤 「실행」을 누릅니다. 설치 후에는 작업 표시줄 트레이 아이콘에서 바로 열 수 있습니다.

브라우저 탭 대신 독립 창으로 쓰고 싶다면 Chrome이나 Edge 주소창의 앱 설치 아이콘 또는 설정 > 일반에서 앱으로 설치할 수 있습니다. Aether 메뉴 막대(트레이) 앱이 켜져 있어야 열립니다.

설치 파일은 macOS(Apple Silicon)와 Windows(64비트)용이 있습니다. 리눅스용 설치 파일은 없으며, 리눅스에서는 소스를 받아 화면 없는 서버로 실행합니다.

### 소스에서 실행

Node.js 24가 필요합니다. 소스에서 이렇게 실행합니다.

```bash
npm --prefix web ci --include=dev
npm --prefix web run build
npm --prefix server ci --include=dev
npm --prefix server start
```

브라우저에서 <http://127.0.0.1:8787>을 엽니다. 설정은 [`server/.env.example`](server/.env.example)을 `server/.env`로 복사해 고칩니다.

테스트는 이 명령으로 실행합니다.

```bash
npm --prefix server test
```

### 리눅스 헤드리스 서버 (systemd)

Node.js 24와 터미널 모듈을 빌드할 도구(`python3`, `make`, `g++`)가 필요합니다. root가 아닌 일반 사용자로 실행합니다.

```bash
npm --prefix web ci --include=dev
npm --prefix web run build
npm --prefix server ci --include=dev
bash deploy/linux/install-systemd.sh   # --dry-run을 붙이면 유닛 내용만 출력
loginctl enable-linger "$USER"         # 로그아웃한 뒤에도 계속 실행
```

처음 켜면 `127.0.0.1`에서만 열리는 첫 설정 화면이 뜹니다. 내 컴퓨터에서 SSH로 포트를 전달한 뒤, 설정 파일에 적힌 주소를 엽니다.

```bash
ssh -L 8787:127.0.0.1:8787 user@server   # 내 컴퓨터에서
cat ~/.config/aether/setup-url.txt       # 서버에서
```

주소의 포트가 다르면 그 포트를 전달합니다. 설정은 `~/.config/aether`, 데이터는 `~/.local/share/aether`에 저장합니다(`XDG_CONFIG_HOME`, `XDG_DATA_HOME`을 따릅니다). 로그는 `journalctl --user -u aether`로 봅니다. 비밀번호를 잊었으면 `server/` 안에서 `node --import tsx start.ts --reset-password`를 실행합니다.

## 접속 범위와 보안

- **기본값:** 기본적으로 `127.0.0.1`(이 컴퓨터)에만 열립니다. 배포 설치본은 첫 실행에서 비밀번호 인증을 설정하며, 소스 직접 실행은 `AETHER_AUTH_MODE=off`로 시작하되 인증 없이 루프백 밖 주소로 바인딩하면 부팅을 거부합니다.
- **내장 방어선:** 모든 `/api` 경로에 `Host`와 교차 출처 검사를 적용하고, AI 자식 프로세스를 띄울 때 서버 시크릿을 환경 변수에서 제거하며, `.env`·`.ssh`·개인키 같은 민감 경로는 폴더 선택 차단과 대화 기록 가림을 적용합니다. `password` 모드에서는 터미널, 프로젝트 명령 실행, 외부 ACP 등록, Git 푸시·PR, 백업 복원, 원격 접속 설정 같은 고위험 작업에 5분 단기 비밀번호·패스키 재확인을 요구합니다.
- **추가 잠금 옵션:** 원격 터미널이나 셸 명령을 막으려면 `AETHER_REMOTE_TERMINAL=0`, `AETHER_REMOTE_SHELL_COMMANDS=0`을 설정하고, 작업 폴더 범위를 제한하려면 `AETHER_ALLOWED_ROOTS`를 지정하세요. 전체 위협 모델, 방어 계층, 취약점 제보 절차는 [`SECURITY.md`](SECURITY.md)에 정리되어 있습니다.
- **비밀번호를 잊었을 때:** 설치한 컴퓨터에서 아래 명령을 실행하거나(macOS) 설치 폴더 안의 `bin\reset-password.cmd`를 실행해(Windows) 새 비밀번호를 두 번 입력하세요. 서버를 먼저 멈출 필요는 없습니다. 비밀번호를 바꾸면 모든 기기의 로그인이 풀리니 새 비밀번호로 다시 로그인하세요.

  ```bash
  # macOS
  /Applications/Aether.app/Contents/Resources/core/node/bin/node /Applications/Aether.app/Contents/Resources/core/server/index.mjs --reset-password
  ```
- **다른 기기에서 쓸 때:** 인터넷에 직접 열지 말고 「폰에서 쓰기」처럼 Tailscale 안에서만 여세요. 소스에서 직접 실행한다면 `server/.env`의 `AETHER_AUTH_MODE`로 인증을 먼저 켜세요. 인증 설정은 [`server/.env.example`](server/.env.example)을 보세요.
- **주의:** AI 에이전트는 이 컴퓨터에서 파일을 고치고 명령을 실행할 수 있습니다. 승인 설정을 확인하고 쓰세요.

## 라이선스

코드는 [Apache License 2.0](LICENSE)으로 제공합니다. 함께 들어 있는 외부 저작물은 [`NOTICE`](NOTICE)에 적었습니다.

Aether의 이름과 로고, 캐릭터 그림은 이 라이선스에 포함되지 않습니다. 수정한 버전을 배포하려면 해당 파일을 바꾸고 다른 이름을 써야 합니다. 자세한 내용은 [`BRAND.md`](BRAND.md)를 보세요.
