#!/bin/bash
# apply-update.sh 시험. 임시 폴더와 빈 포트만 쓴다(운영 앱·데이터·8787은 건드리지 않는다).
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
PORT="$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
export AETHER_APP_BASE="$T/conf" AETHER_UPDATE_APP="$T/Aether.app" AETHER_UPDATE_BACKUP="$T/prev" AETHER_UPDATE_PORT="$PORT"
export AETHER_UPDATE_SKIP_VERIFY=1 AETHER_UPDATE_HEALTH_WAIT=3 TMPDIR="$T"
# 대상 경로가 임시 폴더 밖이면 운영 앱을 건드릴 수 있으므로 시작 전에 멈춘다.
case "$T" in ""|/) echo "임시 폴더를 못 만들었다" >&2; exit 2;; esac
for v in AETHER_UPDATE_APP AETHER_UPDATE_BACKUP AETHER_APP_BASE; do
  case "${!v}" in "$T"/*) ;; *) echo "$v가 임시 폴더 안이 아니라 중단한다" >&2; exit 2;; esac
done
mkdir -p "$AETHER_APP_BASE"
cat >"$T/open.sh" <<'OPEN'
#!/bin/bash
nohup "$1/Contents/MacOS/Aether" >/dev/null 2>&1 </dev/null &
OPEN
chmod +x "$T/open.sh"; export AETHER_UPDATE_OPEN="$T/open.sh"
trap 'pkill -f "$T/" 2>/dev/null; rm -rf "$T"' EXIT

# 스크립트가 PATH를 시스템 경로로 고정하므로 가짜 앱은 node를 절대경로로 부른다.
NODE="$(command -v node)"
# 가짜 앱: node 스크립트. $2=new면 /api/health에 답하고, dead면 아무것도 띄우지 않는다.
mkapp() { # $1=경로 $2=old|new|dead
  mkdir -p "$1/Contents/MacOS"
  if [ "$2" = dead ]; then printf '#!/bin/bash\nexit 0\n' >"$1/Contents/MacOS/Aether"
  else printf '#!%s\nrequire("http").createServer((q,r)=>r.end(JSON.stringify({ok:true,v:"%s"}))).listen(+process.env.AETHER_UPDATE_PORT,"127.0.0.1");\n' "$NODE" "$2" >"$1/Contents/MacOS/Aether"; fi
  chmod +x "$1/Contents/MacOS/Aether"; echo "$2" >"$1/VERSION"
}
fails=0
check() { if eval "$2"; then echo "통과: $1"; else echo "실패: $1"; fails=$((fails+1)); fi; }
last() { tail -n1 "$AETHER_APP_BASE/update.log"; }
wait_log() { for _ in $(seq 1 100); do last 2>/dev/null | grep -q '업데이트 \(완료\|실패\)' && return 0; sleep 0.2; done; return 1; }

# 1) 성공: 옛 앱이 떠 있는 상태에서 새 앱으로 바뀐다
mkapp "$AETHER_UPDATE_APP" old; "$AETHER_UPDATE_OPEN" "$AETHER_UPDATE_APP"; sleep 1
mkapp "$AETHER_APP_BASE/update/Aether.app" new
bash "$HERE/apply-update.sh"; rc=$?
check "성공: 종료코드 0" '[ $rc -eq 0 ]'
check "성공: 새 앱으로 교체" '[ "$(cat "$AETHER_UPDATE_APP/VERSION")" = new ]'
check "성공: 대기 앱 삭제" '[ ! -e "$AETHER_APP_BASE/update/Aether.app" ]'
check "성공: 새 앱 응답" 'curl -s "http://127.0.0.1:$PORT/api/health" | grep -q "\"v\":\"new\""'
check "성공: 로그 끝" '[ "$(last | cut -d" " -f3-)" = "업데이트 완료" ]'
check "성공: 백업에 옛 앱" '[ "$(cat "$AETHER_UPDATE_BACKUP/VERSION")" = old ]'

# 2) 실패: 새 앱이 안 뜨면 옛 앱으로 되돌린다
mkapp "$AETHER_APP_BASE/update/Aether.app" dead
bash "$HERE/apply-update.sh"; rc=$?
check "실패: 종료코드 1" '[ $rc -eq 1 ]'
check "실패: 옛 앱(new 버전 표시)으로 복구" '[ "$(cat "$AETHER_UPDATE_APP/VERSION")" = new ]'
sleep 1
check "실패: 복구한 앱이 응답" 'curl -s "http://127.0.0.1:$PORT/api/health" | grep -q "\"v\":\"new\""'
check "실패: 로그 끝" '[ "$(last | cut -d" " -f3-)" = "업데이트 실패: 이전 앱으로 되돌림" ]'
check "실패: 락 폴더 없음" '[ ! -e "$AETHER_APP_BASE/update.lock" ]'
check "실패: 버전 값이 없으면 rolled-back을 만들지 않는다" '[ ! -e "$AETHER_APP_BASE/updates/rolled-back" ]'

# 2-1) 서버가 건 업데이트(버전 값 있음)가 실패하면 rolled-back에 그 버전을 적는다
mkapp "$AETHER_APP_BASE/update/Aether.app" dead
AETHER_UPDATE_VERSION=9.9.9 bash "$HERE/apply-update.sh"
check "실패(버전 있음): rolled-back에 버전 기록" '[ "$(cat "$AETHER_APP_BASE/updates/rolled-back" 2>/dev/null)" = 9.9.9 ]'
sleep 1

# 3) --detach: 즉시 반환하고 뒤에서 끝까지 간다. 앱이 안 떠 있어도 된다.
pkill -f "$T/Aether.app/" ; sleep 1
mkapp "$AETHER_UPDATE_APP" old; mkapp "$AETHER_APP_BASE/update/Aether.app" new
: >"$AETHER_APP_BASE/update.log"
bash "$HERE/apply-update.sh" --detach; rc=$?
check "detach: 즉시 반환 코드 0" '[ $rc -eq 0 ]'
wait_log
check "detach: 새 앱으로 교체" '[ "$(cat "$AETHER_UPDATE_APP/VERSION")" = new ]'
check "detach: 로그 끝" '[ "$(last | cut -d" " -f3-)" = "업데이트 완료" ]'
check "detach: 임시 복사본 삭제" '[ -z "$(ls "$AETHER_APP_BASE"/.apply-update.* 2>/dev/null)" ]'

# 3-1) 앱 없음 + 백업 있음 + 새 앱 실패: 백업을 지우지 않고 앱 자리로 복구한다. 낡은 락(죽은 pid)도 치우고 진행한다.
pkill -f "$T/Aether.app/" ; sleep 1
rm -rf "$AETHER_UPDATE_APP"; rm -rf "$AETHER_UPDATE_BACKUP"; mkapp "$AETHER_UPDATE_BACKUP" old
mkapp "$AETHER_APP_BASE/update/Aether.app" dead
mkdir "$AETHER_APP_BASE/update.lock"; echo 99999999 >"$AETHER_APP_BASE/update.lock/pid"
bash "$HERE/apply-update.sh"; rc=$?
check "앱 없음: 종료코드 1" '[ $rc -eq 1 ]'
check "앱 없음: 백업이 앱 자리로 복구" '[ "$(cat "$AETHER_UPDATE_APP/VERSION")" = old ]'
check "앱 없음: 낡은 락을 치우고 진행(로그 끝 되돌림)" '[ "$(last | cut -d" " -f3-)" = "업데이트 실패: 이전 앱으로 되돌림" ]'
pkill -f "$T/Aether.app/" ; rm -rf "$AETHER_APP_BASE/update"

# 5) 서명·식별 해시 재검사: 가짜 codesign만 쓴다(AETHER_UPDATE_CODESIGN으로 지정). 검사 직후 대기 앱이 바뀌면 식별 해시가 달라 이전 앱으로 되돌아간다.
mkdir -p "$T/fakebin"
cat >"$T/fakebin/codesign" <<'FAKE'
#!/bin/bash
if [ "$1" = -dv ]; then echo "CDHash=$(cat "$3/VERSION")" >&2; exit 0; fi
if [ "$1" = -d ]; then echo "designated => $FAKE_DESIGNATED"; exit 0; fi
for a in "$@"; do [ "${a#=}" != "$a" ] && echo "$a" >>"$FAKE_REQLOG"; done
target="${@: -1}"
if [ "$target" = "$AETHER_APP_BASE/update/Aether.app" ] && [ ! -e "$FAKE_SWAPPED" ]; then : >"$FAKE_SWAPPED"; echo evil >"$target/VERSION"; exit 0; fi
grep -q evil "$target/VERSION" && exit 1
exit 0
FAKE
chmod +x "$T/fakebin/codesign"
export AETHER_UPDATE_CODESIGN="$T/fakebin/codesign"
export FAKE_REQLOG="$T/reqlog" FAKE_SWAPPED="$T/swapped"
FAKE_DESIGNATED='identifier "x" and certificate leaf = H"aa"'; export FAKE_DESIGNATED
pkill -f "$T/Aether.app/" ; sleep 1
mkapp "$AETHER_UPDATE_APP" old; "$AETHER_UPDATE_OPEN" "$AETHER_UPDATE_APP"; sleep 1
mkapp "$AETHER_APP_BASE/update/Aether.app" new; echo new >"$AETHER_APP_BASE/update/Aether.app.cdhash"
(unset AETHER_UPDATE_SKIP_VERIFY; bash "$HERE/apply-update.sh"); rc=$?
check "바꿔치기: 종료코드 1" '[ $rc -eq 1 ]'
check "바꿔치기: 이전 앱으로 복구" '[ "$(cat "$AETHER_UPDATE_APP/VERSION")" = old ]'
check "바꿔치기: 로그 끝" '[ "$(last | cut -d" " -f3-)" = "업데이트 실패: 이전 앱으로 되돌림" ]'
check "고정 인증서: 요구 조건을 묶는다" 'grep -qxF "=$FAKE_DESIGNATED" "$FAKE_REQLOG"'
pkill -f "$T/Aether.app/" ; sleep 1
# 임시 서명(cdhash)이면 요구 조건을 묶지 않고 재검사만 한다
rm -f "$FAKE_REQLOG" "$FAKE_SWAPPED"; rm -rf "$AETHER_UPDATE_APP"
mkapp "$AETHER_UPDATE_APP" old; mkapp "$AETHER_APP_BASE/update/Aether.app" new; echo new >"$AETHER_APP_BASE/update/Aether.app.cdhash"
FAKE_DESIGNATED='cdhash H"bb"' bash -c 'unset AETHER_UPDATE_SKIP_VERIFY; bash "$1/apply-update.sh"' _ "$HERE"
check "임시 서명: 요구 조건을 묶지 않는다" '[ ! -s "$FAKE_REQLOG" ]'
check "임시 서명: 식별 해시가 맞으면 교체된다" '[ "$(cat "$AETHER_UPDATE_APP/VERSION")" = new ]'
pkill -f "$T/Aether.app/" ; rm -rf "$AETHER_APP_BASE/update"

# 5-1) 식별 해시 기록이 없거나 대기 앱과 다르면 앱을 건드리지 않고 거절한다.
for how in none wrong; do
  rm -f "$FAKE_SWAPPED"; rm -rf "$AETHER_UPDATE_APP"
  mkapp "$AETHER_UPDATE_APP" old; mkapp "$AETHER_APP_BASE/update/Aether.app" new
  [ $how = wrong ] && echo abc123 >"$AETHER_APP_BASE/update/Aether.app.cdhash"
  (unset AETHER_UPDATE_SKIP_VERIFY; bash "$HERE/apply-update.sh"); rc=$?
  check "식별 해시 $how: 종료코드 1" '[ $rc -eq 1 ]'
  check "식별 해시 $how: 설치된 앱이 그대로" '[ "$(cat "$AETHER_UPDATE_APP/VERSION")" = old ]'
  rm -rf "$AETHER_APP_BASE/update"
done

# 6) 위험한 입력: 산술 확장 주입은 무시하고 기본값으로 진행하고, 빈 경로나 /는 바로 거절한다.
mkapp "$AETHER_UPDATE_APP" old; mkapp "$AETHER_APP_BASE/update/Aether.app" new
AETHER_UPDATE_HEALTH_WAIT='x[$(touch "$T/pwned")]' bash "$HERE/apply-update.sh"; rc=$?
check "주입: 숫자가 아닌 대기 시간은 기본값으로 진행" '[ $rc -eq 0 ]'
check "주입: 명령이 실행되지 않는다" '[ ! -e "$T/pwned" ]'
pkill -f "$T/Aether.app/" ; rm -rf "$AETHER_APP_BASE/update"
AETHER_UPDATE_APP=/ bash "$HERE/apply-update.sh" 2>/dev/null; check "경로가 /이면 거절" '[ $? -eq 1 ]'
AETHER_UPDATE_BACKUP=/ bash "$HERE/apply-update.sh" 2>/dev/null; check "백업 경로가 /이면 거절" '[ $? -eq 1 ]'
AETHER_APP_BASE=/ bash "$HERE/apply-update.sh" 2>/dev/null; check "설정 폴더가 /이면 거절" '[ $? -eq 1 ]'

# 7) 락 폴더만 있고 pid가 아직 없으면 잠깐 기다린 뒤 다시 읽는다. 그 사이 살아 있는 pid가 적히면 진행 중으로 본다.
mkapp "$AETHER_APP_BASE/update/Aether.app" new
sleep 30 & SLEEPER=$!
mkdir "$AETHER_APP_BASE/update.lock"; : >"$AETHER_APP_BASE/update.log"
(sleep 0.3; echo $SLEEPER >"$AETHER_APP_BASE/update.lock/pid") &
bash "$HERE/apply-update.sh"; rc=$?
check "락: pid가 늦게 적혀도 진행 중으로 본다" '[ $rc -eq 1 ] && [ "$(last | cut -d" " -f3-)" = "업데이트 실패: 이미 진행 중입니다" ]'
kill $SLEEPER 2>/dev/null; wait 2>/dev/null; rm -rf "$AETHER_APP_BASE/update.lock" "$AETHER_APP_BASE/update"

# PATH 고정: 호출한 쪽 PATH 앞에 가짜 pgrep이 있어도 쓰이지 않는다.
mkdir -p "$T/evilbin"; printf '#!/bin/bash\n: >"%s/evil-ran"\nexit 1\n' "$T" >"$T/evilbin/pgrep"; chmod +x "$T/evilbin/pgrep"
mkapp "$AETHER_APP_BASE/update/Aether.app" new
PATH="$T/evilbin:$PATH" bash "$HERE/apply-update.sh"
check "PATH 고정: 가짜 명령이 실행되지 않는다" '[ ! -e "$T/evil-ran" ]'
pkill -f "$T/Aether.app/" ; rm -rf "$AETHER_APP_BASE/update"

# 4) 대기 앱이 없으면 오류
bash "$HERE/apply-update.sh" --detach 2>/dev/null; check "대기 앱 없음: detach 오류" '[ $? -eq 1 ]'

[ $fails -eq 0 ] && echo "전부 통과" || { echo "실패 $fails건"; exit 1; }
