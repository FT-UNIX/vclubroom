#!/usr/bin/env bash
# Measures how long the site stops answering while something changes it, a deploy most of all (E66-S01): asks a few
# routes through the proxy every 200 ms and reports, per route, the longest run of failed answers. Not for production:
# it sends a request every 200 ms per route. Its POSTs carry no session, so they're refused (401/403) and change nothing;
# they avoid the sign-in route, whose rate limit answers 503 after a few tries.
#   scripts/measure-deploy-gap.sh http://127.0.0.1:8080 [seconds]     (stops after the seconds, on Ctrl-C or SIGTERM)
# A failed answer is no answer at all (refused, timed out) or a 502, 503 or 504 from the proxy. A 401, 403 or 429 is
# an answer: the backend was there to give it. The routes: one served by each backend, a GET and a POST each.
set -uo pipefail

base=${1:?usage: scripts/measure-deploy-gap.sh <base-url> [seconds]}; base=${base%/}
duration=${2:-0}
names=("GET /api/status (rust public)" "GET /api/me (java)" "POST /api/channels/…/messages (java)" "POST /api/clubs/…/goals (rust api)")
args=(
  "$base/api/status"
  "$base/api/me"
  "-X POST -H Content-Type:application/json --data {} $base/api/channels/00000000-0000-0000-0000-000000000000/messages"
  "-X POST -H Content-Type:application/json --data {} $base/api/clubs/00000000-0000-0000-0000-000000000000/goals"
)
now() { date +%s%3N; }
declare -a down_since longest failures total
for i in "${!names[@]}"; do down_since[i]=0; longest[i]=0; failures[i]=0; total[i]=0; done
start=$(now)

report() {
  local i end gap
  end=$(now)
  printf '\n%-36s %8s %8s %12s\n' route asked failed "longest gap"
  for i in "${!names[@]}"; do
    gap=${longest[i]}
    [ "${down_since[i]}" -eq 0 ] || gap=$(( end - down_since[i] > gap ? end - down_since[i] : gap ))
    printf '%-36s %8d %8d %9d ms\n' "${names[i]}" "${total[i]}" "${failures[i]}" "$gap"
  done
  printf 'over %d s\n' $(( (end - start) / 1000 ))
  exit 0
}
trap report INT TERM

while :; do
  round=$(now)
  for i in "${!names[@]}"; do
    # shellcheck disable=SC2086  # the arguments are split on purpose
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 ${args[i]} 2>/dev/null)
    total[i]=$(( total[i] + 1 ))
    t=$(now)
    case $code in
      000|502|503|504)
        failures[i]=$(( failures[i] + 1 ))
        [ "${down_since[i]}" -ne 0 ] || down_since[i]=$t ;;
      *)
        if [ "${down_since[i]}" -ne 0 ]; then
          gap=$(( t - down_since[i] )); [ "$gap" -le "${longest[i]}" ] || longest[i]=$gap
          down_since[i]=0
        fi ;;
    esac
  done
  [ "$duration" -eq 0 ] || [ $(( $(now) - start )) -lt $(( duration * 1000 )) ] || report
  left=$(( 200 - ($(now) - round) )); [ "$left" -le 0 ] || sleep "0.$(printf '%03d' "$left")"
done
