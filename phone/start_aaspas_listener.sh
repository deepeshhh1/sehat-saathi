#!/data/data/com.termux/files/usr/bin/bash
set -u
PROJECT_DIR="${AASPAS_PROJECT_DIR:-$HOME/sehat_sutra}"
LOG_FILE="$HOME/aaspas_listener.log"
CONFIG="$PROJECT_DIR/aaspas.env"
[ -f "$CONFIG" ] || { echo "Missing $CONFIG. Run setup_phone.sh once."; exit 1; }
set -a
. "$CONFIG"
set +a
export AASPAS_CONFIG="$CONFIG"
export PYTHONUNBUFFERED=1
exec 9>"$HOME/.aaspas-supervisor.lock"
flock -n 9 || exit 0
termux-wake-lock
child=''
cleanup() {
  [ -z "$child" ] || kill "$child" 2>/dev/null || true
  termux-wake-unlock
}
trap cleanup EXIT
trap 'exit 0' TERM INT
delay=2
host="${AASPAS_PROXY_HOST:-${AASPAS_HOST:-${VICTUS_IP:-}}}"
port="${AASPAS_PROXY_PORT:-${PROXY_PORT:-9876}}"
[ -n "$host" ] || { echo 'Configure AASPAS_PROXY_HOST'; exit 1; }
cd "$PROJECT_DIR" || exit 1
while true; do
  # Bound log growth. Old log remains available for diagnosis.
  if [ -f "$LOG_FILE" ] && [ "$(wc -c < "$LOG_FILE")" -gt 5242880 ]; then
    mv "$LOG_FILE" "$LOG_FILE.previous"
  fi
  if ! curl -fsS --connect-timeout 3 --max-time 5 "http://$host:$port/health" >/dev/null 2>&1; then
    printf '%s [WAIT] Wi-Fi/proxy unavailable; retry in %ss\n' "$(date -Iseconds)" "$delay" >> "$LOG_FILE"
    sleep "$delay"
    delay=$(( delay < 30 ? delay * 2 : 30 ))
    [ "$delay" -le 30 ] || delay=30
    continue
  fi
  printf '%s [START] Listener; proxy reachable\n' "$(date -Iseconds)" >> "$LOG_FILE"
  started=$SECONDS
  python -u patient_listener.py --no-diag >> "$LOG_FILE" 2>&1 &
  child=$!
  wait "$child"
  result=$?
  child=''
  elapsed=$((SECONDS - started))
  printf '%s [RESTART] Listener exited %s after %ss\n' "$(date -Iseconds)" "$result" "$elapsed" >> "$LOG_FILE"
  [ "$elapsed" -lt 60 ] || delay=2
  sleep "$delay"
  delay=$(( delay < 30 ? delay * 2 : 30 ))
  [ "$delay" -le 30 ] || delay=30
done

