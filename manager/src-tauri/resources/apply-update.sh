#!/bin/bash
# 대기 중인 새 Aether.app(<설정 폴더>/update/Aether.app)으로 설치된 앱을 교체한다.
# 새 앱이 응답하지 않으면 이전 앱으로 되돌린다. 진행은 <설정 폴더>/update.log에 남긴다.
# 사용: apply-update.sh [--detach]   --detach는 새 세션에서 따로 돌려 바로 반환한다(호출한 프로세스가 앱 종료와 함께 죽어도 끝까지 간다).
# 환경(시험용 재정의): AETHER_APP_BASE, AETHER_UPDATE_APP, AETHER_UPDATE_PORT, AETHER_UPDATE_BACKUP,
#   AETHER_UPDATE_VERSION(서버가 건 업데이트의 버전, 되돌릴 때 rolled-back에 적는다),
#   AETHER_UPDATE_SKIP_VERIFY=1(서명·앱 식별 해시 검사 생략), AETHER_UPDATE_OPEN(앱을 여는 명령), AETHER_UPDATE_HEALTH_WAIT(초, 기본 60),
#   AETHER_UPDATE_CODESIGN(codesign 실행 파일 경로)
#   호출하는 쪽(관리 앱, 서버, 빌드 스크립트)은 환경을 비우고 AETHER_APP_BASE, AETHER_UPDATE_VERSION만 넘기므로 운영에서는 위 재정의가 들어오지 않는다.
# 대기 앱은 서버(또는 빌드 스크립트)가 서명 검사 뒤 <설정 폴더>/update/Aether.app.cdhash에 적어 둔 앱 식별 해시(CDHash)와 같을 때만 설치한다. 파일이 없으면 거절한다.
# 호출한 쪽의 PATH를 믿지 않도록 시스템 경로로 고정한다(같은 이름의 가짜 명령이 앞서 실행되는 것을 막는다).
PATH="/usr/bin:/bin:/usr/sbin:/sbin"
export PATH
CONF="${AETHER_APP_BASE:-$HOME/Library/Application Support/Aether}"
APP="${AETHER_UPDATE_APP:-/Applications/Aether.app}"
BACKUP="${AETHER_UPDATE_BACKUP:-$HOME/Library/Caches/Aether-previous-app}"
STAGED="$CONF/update/Aether.app"
LOG="$CONF/update.log"
OPEN="${AETHER_UPDATE_OPEN:-/usr/bin/open}"
CODESIGN="${AETHER_UPDATE_CODESIGN:-/usr/bin/codesign}"
META="$CONF/update/Aether.app.cdhash"
PORT="${AETHER_UPDATE_PORT:-$(/usr/bin/plutil -extract port raw -o - "$CONF/config.json" 2>/dev/null)}"
PORT="${PORT:-8787}"
# 숫자가 아닌 값은 쓰지 않는다(산술 확장으로 명령이 실행되지 않게).
[[ "$PORT" =~ ^[0-9]+$ ]] || PORT=8787
HEALTH_WAIT="${AETHER_UPDATE_HEALTH_WAIT:-60}"
[[ "$HEALTH_WAIT" =~ ^[0-9]+$ ]] || HEALTH_WAIT=60
# 경로가 비었거나 /이면 rm -rf가 시스템을 지울 수 있으므로 시작 전에 멈춘다.
for _p in "$CONF" "$APP" "$BACKUP"; do
  case "$_p" in ""|/) echo "잘못된 경로입니다: '$_p'" >&2; exit 1;; esac
done

if [ "${1:-}" = "--detach" ] && [ -z "${AETHER_UPDATE_DETACHED:-}" ]; then
  [ -d "$STAGED" ] || { echo "적용할 업데이트가 없습니다: $STAGED" >&2; exit 1; }
  # 다른 사용자가 바꿔치기할 수 없게 공용 임시 폴더가 아니라 설정 폴더 안에 둔다.
  mkdir -p -m 700 "$CONF" || exit 1
  COPY="$(mktemp "$CONF/.apply-update.XXXXXX")" || exit 1
  cp "$0" "$COPY"
  AETHER_UPDATE_DETACHED="$COPY" nohup /usr/bin/perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' /bin/bash "$COPY" >/dev/null 2>&1 </dev/null &
  exit 0
fi

mkdir -p "$CONF"
log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>"$LOG"; }
LOCKED="" MOVED=""
cleanup() { [ -n "$LOCKED" ] && rm -rf "$CONF/update.lock"; [ -n "${AETHER_UPDATE_DETACHED:-}" ] && rm -f "$AETHER_UPDATE_DETACHED"; }
trap cleanup EXIT

app_running() { /usr/bin/pgrep -f "$APP/Contents/(MacOS|Resources/core)/" >/dev/null; }
quit_app() {
  /usr/bin/pkill -TERM -f "$APP/Contents/MacOS/Aether" 2>/dev/null
  for _ in $(seq 1 60); do app_running || return 0; sleep 0.5; done
  /usr/bin/pkill -KILL -f "$APP/Contents/" 2>/dev/null
  sleep 1
}
healthy() { /usr/bin/curl -s -m 2 "http://127.0.0.1:$PORT/api/health" | grep -q '"ok":true'; }

fail() {
  if [ -n "$MOVED" ]; then
    log "새 앱이 정상으로 뜨지 않아 이전 앱으로 되돌립니다: $1"
    # 서버가 건 업데이트면 실패한 버전을 남겨 웹이 되돌림을 알리게 한다(메뉴에서 적용한 경우는 버전이 없어 남기지 않는다).
    [ -n "${AETHER_UPDATE_VERSION:-}" ] && { mkdir -p "$CONF/updates"; printf '%s' "$AETHER_UPDATE_VERSION" >"$CONF/updates/rolled-back"; }
    quit_app
    rm -rf "$APP"
    if mv "$BACKUP" "$APP"; then
      "$OPEN" "$APP"
      log "업데이트 실패: 이전 앱으로 되돌림"
    else
      log "업데이트 실패: 되돌리지 못했습니다. 이전 앱은 $BACKUP 에 있습니다"
    fi
  else
    log "업데이트 실패: $1"
  fi
  exit 1
}

# 락 폴더에 pid를 적는다. 잡기에 실패했는데 그 pid가 죽어 있으면 낡은 락이므로 지우고 한 번 다시 잡는다.
if ! mkdir "$CONF/update.lock" 2>/dev/null; then
  # 다른 프로세스가 폴더를 만든 직후 pid를 적기 전일 수 있으니, 비었으면 1초 뒤 한 번 더 읽는다.
  LOCK_PID="$(cat "$CONF/update.lock/pid" 2>/dev/null)"
  [ -n "$LOCK_PID" ] || { sleep 1; LOCK_PID="$(cat "$CONF/update.lock/pid" 2>/dev/null)"; }
  kill -0 "$LOCK_PID" 2>/dev/null && { log "업데이트 실패: 이미 진행 중입니다"; exit 1; }
  rm -rf "$CONF/update.lock"
  mkdir "$CONF/update.lock" 2>/dev/null || { log "업데이트 실패: 이미 진행 중입니다"; exit 1; }
fi
echo $$ >"$CONF/update.lock/pid"
LOCKED=1
log "업데이트 시작"
[ -d "$STAGED" ] || fail "대기 중인 앱이 없습니다($STAGED)"
# 지금 설치된 앱이 고정 인증서로 서명돼 있으면 그 요구 조건을 새 앱 검사에 묶는다(임시 서명은 cdhash가 들어 있어 묶지 않는다).
REQ=()
cdhash_of() { "$CODESIGN" -dv --verbose=4 "$1" 2>&1 | sed -n 's/^CDHash=//p'; }
if [ "${AETHER_UPDATE_SKIP_VERIFY:-}" != 1 ]; then
  # 임시 서명 앱은 아무 앱이나 서명 검사를 통과하므로, 받을 때 기록해 둔 앱 식별 해시와 같은 앱만 설치한다.
  WANT="$(cat "$META" 2>/dev/null)"
  [[ "$WANT" =~ ^[0-9a-f]+$ ]] || fail "대기 앱의 식별 해시 기록이 없거나 올바르지 않습니다"
  DREQ="$("$CODESIGN" -d -r- "$APP" 2>/dev/null | sed -n 's/^designated => //p')"
  case "$DREQ" in ""|*cdhash*) ;; *) REQ=(-R "=$DREQ") ;; esac
  "$CODESIGN" --verify --deep --strict ${REQ[@]+"${REQ[@]}"} "$STAGED" 2>>"$LOG" || fail "새 앱의 서명 검사에 실패했습니다"
  log "서명 검사 통과"
fi

log "실행 중인 앱을 종료합니다"
quit_app
mkdir -p "$(dirname "$BACKUP")"
if [ -d "$APP" ]; then
  rm -rf "$BACKUP"
  [ -e "$BACKUP" ] && fail "백업 자리를 비우지 못했습니다"
  mv "$APP" "$BACKUP" 2>>"$LOG" || fail "이전 앱을 백업 자리로 옮기지 못했습니다"
  MOVED=1
elif [ -d "$BACKUP" ]; then
  MOVED=1  # 앱이 없으면 기존 백업을 지우지 않고 되돌림 대상으로 쓴다
fi
# 복사 직전에 대기 앱이 기록된 앱 그대로인지 다시 확인한다(MOVED가 선 뒤라 실패하면 이전 앱으로 되돌아간다).
[ "${AETHER_UPDATE_SKIP_VERIFY:-}" = 1 ] || [ "$(cdhash_of "$STAGED")" = "$WANT" ] || fail "대기 앱이 받은 앱과 다릅니다"
/usr/bin/ditto "$STAGED" "$APP" 2>>"$LOG" || fail "새 앱을 복사하지 못했습니다"
# 검사한 뒤 대기 앱이 바뀌었을 수 있으니, 실제로 설치된 앱을 다시 검사한다.
if [ "${AETHER_UPDATE_SKIP_VERIFY:-}" != 1 ] && { ! "$CODESIGN" --verify --deep --strict ${REQ[@]+"${REQ[@]}"} "$APP" 2>>"$LOG" || [ "$(cdhash_of "$APP")" != "$WANT" ]; }; then
  [ -n "$MOVED" ] || rm -rf "$APP"
  fail "설치한 앱의 서명 검사에 실패했습니다"
fi
log "새 앱을 엽니다"
"$OPEN" "$APP" 2>>"$LOG" || fail "새 앱을 열지 못했습니다"

for _ in $(seq 1 "$(( HEALTH_WAIT * 2 ))"); do
  healthy && break
  sleep 0.5
done
healthy || fail "서버가 응답하지 않습니다"
rm -rf "$STAGED" "$META"
log "업데이트 완료"
