#!/bin/sh
# What the proxy itself does, checked inside its image with seaweedfs pointing at 127.0.0.1 (CI, the routed pass):
# - upload limits (#1152): a stub answers 200 for the storage, so each PUT shows only what nginx lets through. Public
#   images are up to 10 MiB (media.limits.image), private video up to 90 MiB; the server-wide 1 MB applies elsewhere;
# - tokens never reach the access log (#376, #1164): invite and calendar feed paths, and ?token=, in the request and
#   in the Referer;
# - the reset page sends no Referer (#1164).
set -eu
cat > /etc/nginx/conf.d/zz-storage-stub.conf <<'CONF'
server {
    listen 8333;
    client_max_body_size 0;
    location / { return 200; }
}
CONF
log=/var/log/nginx/access.log
rm -f "$log" && touch "$log"                 # the image links it to stdout; a file here, to read back
/docker-entrypoint.sh nginx >/dev/null 2>&1
head -c 2097152 /dev/zero > /tmp/2m
head -c 10485760 /dev/zero > /tmp/10m
head -c 12582912 /dev/zero > /tmp/12m
failed=0
fail() { echo "FAIL $*"; failed=1; }

expect() {   # expect <status> <path> <file>
    got=$(curl -s -o /dev/null -w '%{http_code}' -X PUT --data-binary "@$3" "http://127.0.0.1$2")
    if [ "$got" = "$1" ]; then echo "ok   PUT $(basename "$3") $2 -> $got"; else fail "PUT $(basename "$3") $2 -> $got, expected $1"; fi
}
expect 200 /media-public/club_avatar/x  /tmp/2m      # a phone photo
expect 200 /media-public/club_banner/x  /tmp/10m     # the largest image allowed
expect 413 /media-public/club_banner/x  /tmp/12m     # over the image limit: refused before storage
expect 200 /media-private/post_attachment/x /tmp/12m
expect 413 /api/me                      /tmp/2m      # everything else keeps 1 MB

masked() {   # masked <path> <referer> <secret> <expected in the log>
    : > "$log"
    curl -s -o /dev/null -H "Referer: $2" "http://127.0.0.1$1" || true
    sleep 0.2
    line=$(cat "$log")
    if echo "$line" | grep -qF "$3"; then fail "$1: the log has the token: $line"
    elif ! echo "$line" | grep -qF "$4"; then fail "$1: expected \"$4\" in: $line"
    else echo "ok   $1 logged as $4"; fi
}
masked "/ical/feeds/feedsecret1234.ics"        "-"                                         feedsecret1234 "GET /ical/feeds/[token].ics HTTP/1.1"
masked "/ical/feeds/feedsecret1234"            "-"                                         feedsecret1234 "GET /ical/feeds/[token] HTTP/1.1"
masked "/reset-password?token=resetsecret99"   "-"                                         resetsecret99  "GET /reset-password?token=[token] HTTP/1.1"
masked "/api/x?a=1&token=midsecret77&b=2"      "-"                                         midsecret77    "GET /api/x?a=1&token=[token]&b=2 HTTP/1.1"
masked "/api/me"                               "https://x.example/reset-password?token=refsecret55&z=1" refsecret55 "/reset-password?token=[token]&z=1"
masked "/api/me"                               "https://x.example/invite/invitesecret33"   invitesecret33 "/invite/[token]"
masked "/invite/invitesecret33"                "-"                                         invitesecret33 "GET /invite/[token] HTTP/1.1"

policy() {   # policy <path> <expected Referrer-Policy>
    got=$(curl -s -o /dev/null -D - "http://127.0.0.1$1" | tr -d '\r' | sed -n 's/^[Rr]eferrer-[Pp]olicy: //p')
    if [ "$got" = "$2" ]; then echo "ok   $1 Referrer-Policy: $got"; else fail "$1 Referrer-Policy: \"$got\", expected \"$2\""; fi
}
policy "/reset-password?token=x" "no-referrer"
policy "/" "strict-origin-when-cross-origin"
exit $failed
