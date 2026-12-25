#!/usr/bin/env bash
# Aether 서버를 systemd 사용자 서비스로 등록한다.
#   bash deploy/linux/install-systemd.sh             유닛을 쓰고 켠다
#   bash deploy/linux/install-systemd.sh --dry-run   아무것도 바꾸지 않고 유닛 내용만 출력한다
set -eu

say() { printf '%s\n' "$*" >&2; }
die() { say "오류: $*"; exit 1; }

dry=0
case "${1-}" in
  --dry-run) dry=1 ;;
  "") ;;
  *) die "알 수 없는 인자: $1 (쓸 수 있는 것: --dry-run)" ;;
esac

# 설치 때만 멈추고, 미리 보기에서는 알리기만 한다.
problem() { if [ "$dry" = 1 ]; then say "경고: $*"; else die "$*"; fi; }

[ "$(id -u)" != 0 ] || problem "root로 실행하지 마세요. 서버를 쓸 일반 사용자로 실행하세요."

here=$(cd "$(dirname "$0")" && pwd)
server=$(cd "$here/../.." && pwd)/server
node=$(command -v node) || die "node를 찾을 수 없습니다. Node.js 24를 먼저 설치하세요."

[ -d "$server/node_modules/tsx" ] || problem "서버 의존성이 없습니다: npm --prefix server ci --include=dev"
[ -f "$server/../web/dist/index.html" ] || problem "화면 빌드가 없습니다: npm --prefix web ci --include=dev && npm --prefix web run build"

# 유닛에 넣는 값. systemd는 %를 지정자로 읽으므로 %%로 쓴다. 따옴표·역슬래시·줄바꿈은 지원하지 않는다.
esc() {
  case $1 in
    *'"'* | *\\* | *$'\n'*) die "경로에 따옴표, 역슬래시, 줄바꿈이 있으면 등록할 수 없습니다: $1" ;;
  esac
  printf '%s' "${1//\%/%%}"
}
# ExecStart의 실행 파일 자리는 $도 변수로 읽힐 수 있다.
case $node in *'$'*) die "node 경로에 \$가 있으면 등록할 수 없습니다: $node" ;; esac

wd=$(esc "$server")
node_q=$(esc "$node")
path_q=$(esc "$(dirname "$node"):$PATH")

# 치환 문자열의 &, | 가 특별하게 읽히지 않도록 앞뒤를 잘라 이어 붙인다.
render() {
  while IFS= read -r line || [ -n "$line" ]; do
    case $line in
      *@WORKDIR@*) line=${line%%@WORKDIR@*}$wd${line#*@WORKDIR@} ;;
      *@NODE@*) line=${line%%@NODE@*}$node_q${line#*@NODE@} ;;
      *@PATH@*) line=${line%%@PATH@*}$path_q${line#*@PATH@} ;;
    esac
    printf '%s\n' "$line"
    # 셸에서만 바꾼 XDG 위치를 서비스도 같이 보게 한다.
    if [ "$line" = "[Service]" ]; then
      for name in XDG_CONFIG_HOME XDG_DATA_HOME; do
        if [ -n "${!name-}" ]; then
          value=$(esc "${!name}") || exit 1
          printf 'Environment="%s=%s"\n' "$name" "$value"
        fi
      done
    fi
  done < "$here/aether.service"
}

unit=$(render)

if [ "$dry" = 1 ]; then
  printf '%s\n' "$unit"
  exit 0
fi

command -v systemctl >/dev/null || die "systemctl이 없습니다. systemd를 쓰는 리눅스에서 실행하세요."
config=${XDG_CONFIG_HOME:-$HOME/.config}
mkdir -p "$config/systemd/user"
printf '%s\n' "$unit" > "$config/systemd/user/aether.service"
systemctl --user daemon-reload
systemctl --user enable --now aether.service

say "등록했습니다: $config/systemd/user/aether.service"
say "이미 떠 있던 서비스에 바뀐 내용을 반영하려면: systemctl --user restart aether"
say "로그아웃한 뒤에도 계속 돌리려면: loginctl enable-linger $(id -un)"
say "로그: journalctl --user -u aether"
say "첫 설정 주소: $config/aether/setup-url.txt"
