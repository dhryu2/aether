<p align="center">
  <img src="web/src/assets/chamding-idle.webp" alt="" width="110">
</p>

<h1 align="center">Aether</h1>

<p align="center">
  <strong>터미널 대신 채팅으로 다루는 AI 에이전트</strong>
</p>

<p align="center">
  <a href="README.md">English</a> · 한국어
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-0068d1" alt="Apache 2.0 라이선스"></a>
  <img src="https://img.shields.io/badge/macOS-Apple%20Silicon-0068d1" alt="macOS Apple Silicon">
  <img src="https://img.shields.io/badge/Node.js-24-0068d1" alt="Node.js 24">
</p>

<p align="center">
  <a href="https://aether.dhryu.dev"><strong>웹사이트</strong></a> · <a href="https://aether.dhryu.dev/#install"><strong>macOS 다운로드</strong></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="deploy/readme/hero-ko-dark.png">
    <img src="deploy/readme/hero-ko-light.png" alt="Aether 화면. 왼쪽 목록에 승인을 기다리는 작업이 보이고, 오른쪽 대화에 파일 수정 승인 카드가 떠 있다." width="100%">
  </picture>
</p>

Aether는 내 컴퓨터에 설치해 쓰는 앱입니다. 터미널을 지켜보는 대신 채팅 화면에서 AI 에이전트에게 작업을 맡기고, 질문과 승인 요청에 바로 답합니다.

## 특징

- **터미널 대신 채팅 화면** — AI가 읽은 파일과 실행한 명령이 카드로 표시됩니다.
- **계정 없이 내 컴퓨터에서** — 회원가입이 필요 없고, 대화 기록은 내 컴퓨터에 저장되고, 설정 화면에서 백업과 복원도 할 수 있습니다.
- **얼마나 기다렸는지 목록에서** — 어떤 작업이 얼마나 오래 내 답을 기다리는지 목록에서 바로 확인할 수 있습니다.
- **여러 AI를 한 화면에서** — 작업마다 AI를 고르고 여러 작업을 나란히 열어 둘 수 있습니다.

## <img src="web/src/assets/chamding-inspect.webp" alt="" height="30" align="top"> 스크린샷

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
<td width="42%" align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="deploy/readme/phone-ko-dark.png"><img src="deploy/readme/phone-ko-light.png" alt="폰 브라우저에서 본 승인 카드" width="280"></picture></td>
<td width="58%" valign="middle">

### 폰에서도 같은 화면

기본 설정에서는 설치한 컴퓨터에서만 열립니다. 컴퓨터와 폰에 Tailscale을 설치해 같은 계정으로 로그인한 뒤, 설정 > 서버 정보의 「폰에서 쓰기」를 켜면 폰 브라우저에서도 같은 화면을 쓸 수 있습니다. 컴퓨터가 잠들면 폰에서 열리지 않으니 전원 설정에서 자동 잠자기를 꺼 두세요.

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

## <img src="web/src/assets/chamding-idle.webp" alt="" height="30" align="top"> 시작하기

### 앱 설치

1. <https://aether.dhryu.dev>에서 Mac용 `.dmg` 파일을 다운로드해 엽니다.
2. Aether를 응용 프로그램 폴더로 끌어 넣습니다.
3. 처음 열 때 서명되지 않은 앱이라는 경고가 뜨면 시스템 설정 > 개인정보 보호 및 보안에서 「그래도 열기」를 누릅니다.

지원: macOS(Apple Silicon)만 지원합니다. 윈도우는 준비 중입니다.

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

## 접속 범위와 보안

- **기본값:** 설치한 컴퓨터에서만 접속되고, 로그인 절차는 꺼져 있습니다.
- **비밀번호를 잊었을 때:** 설치한 컴퓨터의 터미널에서 아래 명령을 실행하고 새 비밀번호를 두 번 입력하세요. 서버를 먼저 멈출 필요는 없습니다. 비밀번호를 바꾸면 모든 기기의 로그인이 풀리니 새 비밀번호로 다시 로그인하세요.

  ```bash
  /Applications/Aether.app/Contents/Resources/core/node/bin/node /Applications/Aether.app/Contents/Resources/core/server/index.mjs --reset-password
  ```
- **다른 기기에서 쓸 때:** 인터넷에 직접 열지 말고 「폰에서 쓰기」처럼 Tailscale 안에서만 여세요. 소스에서 직접 실행한다면 `server/.env`의 `AETHER_AUTH_MODE`로 인증을 먼저 켜세요. 인증 설정은 [`server/.env.example`](server/.env.example)을 보세요.
- **주의:** AI 에이전트는 이 컴퓨터에서 파일을 고치고 명령을 실행할 수 있습니다. 승인 설정을 확인하고 쓰세요.

## 라이선스

코드는 [Apache License 2.0](LICENSE)으로 제공합니다. 함께 들어 있는 외부 저작물은 [`NOTICE`](NOTICE)에 적었습니다.

Aether의 이름과 로고, 캐릭터 그림은 이 라이선스에 포함되지 않습니다. 수정한 버전을 배포하려면 해당 파일을 바꾸고 다른 이름을 써야 합니다. 자세한 내용은 [`BRAND.md`](BRAND.md)를 보세요.
