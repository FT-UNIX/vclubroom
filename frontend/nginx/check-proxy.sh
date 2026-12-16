#!/bin/sh
# What the proxy itself does, checked inside its image with seaweedfs pointing at 127.0.0.1 (CI, the routed pass):
# - upload limits (#1152): a stub answers 200 for the storage, so each PUT shows only what nginx lets through. Public
#   images are up to 10 MiB (media.limits.image), private video up to 90 MiB; the server-wide 1 MB applies elsewhere;
# - tokens never reach the access log (#376, #1164): invite and calendar feed paths, and ?token=, in the request and
#   in the Referer;
# - the reset page sends no Referer (#1164);
# - login attempts are counted per IPv4 address and per IPv6 /64 (#1165);
# - link-preview bots opening an invite get the backend's preview head, people get the page (#1128);
# - the sign-in bridge (/_vc/whoami) is told the request it's about by nginx, never by the visitor (#1188): a stub on
#   8080, where the Java and Rust upstreams point here, logs what reaches it; the bridge's answer headers reach the
#   Rust service only from Java's answer: a visitor's own X-Vc-* (#597 B1: the session id and how it signed in too) are
#   emptied on signed-in and public routes alike;
# - #597 C1: a cookie the sign-in check hands over (X-Vc-Set-Cookie) reaches the browser on the Rust route's answer,
#   which keeps its security headers, and on nothing else; Java's check never gets the Rust backend's secret;
# - with the backends away (EF-4, EO-14, #1136): a backend's own 503 passes unchanged, too many logins get a 429
#   problem with Retry-After 60, and once the stub is stopped /api answers a 503 problem and pages the updating page,
#   whose own files still come from this image (#1747).
# - nginx's own redirects stay relative, and /invite without a token goes home (#1878);
# - stored files stay inert (#1492): a public read reaches storage with no query (storage would honour
#   response-content-type and response-content-disposition), uploads and presigned reads keep theirs, and both media
#   locations answer with the sandbox CSP, Content-Disposition inline and nosniff.
set -eu
cat > /etc/nginx/conf.d/zz-storage-stub.conf <<'CONF'
server {
    listen 8333;
    client_max_body_size 0;
    # Says what query reached it, and asks for a download, as storage would when told to (#1492)
    location / {
        default_type image/png;
        add_header X-Stub-Args "$args" always;
        add_header Content-Disposition "attachment" always;
        return 200 "stored";
    }
}
# The backend, saying which address it was asked for (its own log off: only the proxy's masked one is read back).
# Its /internal/whoami logs what the sign-in bridge hears (#1188); one server, as nginx serves only the first on a port.
log_format vc_whoami '$http_x_vc_original_method $http_x_vc_original_uri';
log_format vc_whoami_secret '[$http_x_vc_proxy_secret]';
log_format vc_bridge '$http_x_vc_auth|$http_x_vc_user_id|$http_x_vc_admin|$http_x_vc_last_proof|$http_x_vc_auth_time|$http_x_vc_amr|$http_x_vc_session_id';
server {
    listen 8080;
    access_log off;
    location = /internal/whoami {
        access_log /tmp/whoami.log vc_whoami;
        access_log /tmp/whoami-secret.log vc_whoami_secret;
        add_header X-Vc-Auth anonymous;
        add_header X-Vc-Set-Cookie "__Host-vc_session=stub; Path=/; Secure; HttpOnly; SameSite=Lax";
        return 200;
    }
    location = /api/me/presence { access_log /tmp/bridge.log vc_bridge; return 200; }
    location = /api/public/changelog { access_log /tmp/bridge.log vc_bridge; add_header Cache-Control no-store; return 200; }
    location = /api/own-503 { default_type text/plain; return 503 "the backend's own 503"; }
    location / { default_type text/plain; return 200 "backend $request_uri"; }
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
# #1791: the logged-out page's calls and the bots' head carry the token too
masked "/api/public/invites/publicsecret44"    "-"                                         publicsecret44 "GET /api/public/invites/[token] HTTP/1.1"
masked "/api/public/invites/publicsecret44/preview.html" "-"                               publicsecret44 "GET /api/public/invites/[token]/preview.html HTTP/1.1"

policy() {   # policy <path> <expected Referrer-Policy>
    got=$(curl -s -o /dev/null -D - "http://127.0.0.1$1" | tr -d '\r' | sed -n 's/^[Rr]eferrer-[Pp]olicy: //p')
    if [ "$got" = "$2" ]; then echo "ok   $1 Referrer-Policy: $got"; else fail "$1 Referrer-Policy: \"$got\", expected \"$2\""; fi
}
# #1878 (CL-9): nginx's own redirects are relative (behind the tunnel it sees http on its own port, and an absolute one
# dropped https), and an invite address without its token goes home instead of looping
redirect() {   # redirect <path> <status> <Location>
    headers=$(curl -s -o /dev/null -D - "http://127.0.0.1$1" | tr -d '\r')
    code=$(echo "$headers" | head -1 | cut -d' ' -f2)
    where=$(echo "$headers" | sed -n 's/^[Ll]ocation: //p')
    if [ "$code" = "$2" ] && [ "$where" = "$3" ]; then echo "ok   $1 -> $code $where"; else fail "$1 -> $code \"$where\", expected $2 $3"; fi
}
redirect /invite 302 /
redirect /invite/ 302 /
policy "/reset-password?token=x" "no-referrer"
policy "/confirm-email?token=x" "no-referrer"
policy "/confirm%2Demail?token=x" "no-referrer"          # #1338: encoded too
policy "/%63onfirm-email?token=x" "no-referrer"          # and an encoded letter
policy "/reset%2Dpassword?token=x" "no-referrer"          # #1188 (the code review): an encoded path too
policy "//sign-in-link/x" "no-referrer"
policy "/resets" "strict-origin-when-cross-origin"

# Stored files stay inert (#1492)
media() {   # media <method> <path> <expected query at storage>
    if [ "$1" = HEAD ]; then how=-I; else how="-X $1"; fi
    headers=$(curl -s -o /dev/null -D - $how "http://127.0.0.1$2" | tr -d '\r')
    field() { echo "$headers" | grep -i "^$1: " | head -1 | cut -d' ' -f2-; }
    args=$(field X-Stub-Args) type=$(field Content-Type) csp=$(field Content-Security-Policy)
    disposition=$(field Content-Disposition) sniff=$(field X-Content-Type-Options)
    if [ "$args" != "$3" ]; then fail "$1 $2: storage got \"$args\", expected \"$3\""
    elif [ "$type" != "image/png" ]; then fail "$1 $2: Content-Type \"$type\""
    elif ! echo "$csp" | grep -q "default-src 'none'.*sandbox"; then fail "$1 $2: CSP \"$csp\""
    elif [ "$disposition" != "inline" ] || [ "$sniff" != "nosniff" ]; then fail "$1 $2: \"$disposition\" \"$sniff\""
    else echo "ok   $1 $2: storage got \"$args\", inert"; fi
}
media GET  "/media-public/club_avatar/x?response-content-type=text/html&response-content-disposition=attachment" ""
media HEAD "/media-public/club_avatar/x?response-content-type=text/html" ""
media PUT  "/media-public/club_avatar/x?X-Amz-Signature=abc" "X-Amz-Signature=abc"
media GET  "/media-private/post_attachment/x?X-Amz-Signature=abc" "X-Amz-Signature=abc"
# A presigned private read that asks storage for HTML: its signed query can't change, and the answer is still inert
media GET  "/media-private/post_attachment/x?X-Amz-Signature=abc&response-content-type=text/html" "X-Amz-Signature=abc&response-content-type=text/html"

# The bridge hears the real method and path, even when a visitor sends their own X-Vc-Original-* (#1188)
: > /tmp/whoami.log
curl -s -o /dev/null -X PUT -H "X-Vc-Original-Method: DELETE" -H "X-Vc-Original-Uri: /forged" "http://127.0.0.1/api/me/presence?x=1"
sleep 0.2
heard=$(cat /tmp/whoami.log)
if [ "$heard" = "PUT /api/me/presence?x=1" ]; then echo "ok   whoami hears: $heard"; else fail "whoami heard \"$heard\", expected \"PUT /api/me/presence?x=1\""; fi
policy "/" "strict-origin-when-cross-origin"

# #597 C1: the check's cookie reaches the browser with the Rust route's answer, security headers kept; Java's check
# (the default) never hears the Rust secret; other answers carry no such cookie
: > /tmp/whoami-secret.log
headers=$(curl -s -D - -o /dev/null "http://127.0.0.1/api/me/presence" | tr -d '\r')
if echo "$headers" | grep -qi '^set-cookie: __Host-vc_session=stub; Path=/; Secure; HttpOnly; SameSite=Lax$' \
   && echo "$headers" | grep -qi '^x-content-type-options: nosniff$' && echo "$headers" | grep -qi '^content-security-policy: '
then echo "ok   the sign-in check's cookie reaches the browser, security headers kept"
else fail "the check's cookie on /api/me/presence: $(echo "$headers" | grep -i 'set-cookie\|nosniff' | tr '\n' ' ')"; fi
sleep 0.2
if [ "$(cat /tmp/whoami-secret.log)" = "[-]" ]; then echo "ok   Java's sign-in check gets no Rust secret"
else fail "Java's check heard a secret: $(cat /tmp/whoami-secret.log)"; fi
if curl -s -D - -o /dev/null "http://127.0.0.1/api/public/changelog" | grep -qi '^set-cookie: __Host-vc_session'; then
  fail "a public route carried the check's cookie"; else echo "ok   no check cookie where no check ran"; fi

# A visitor's own bridge headers never reach the Rust service (#597 B1): Java's stub answers only "anonymous" (an
# empty header logs as "-")
forged() {   # forged <path> <expected X-Vc-* as the backend heard them>
    : > /tmp/bridge.log
    curl -s -o /dev/null -H "X-Vc-Auth: session" -H "X-Vc-User-Id: 0193d5a1-7f00-7a00-8000-000000000001" \
        -H "X-Vc-Admin: true" -H "X-Vc-Last-Proof: 4102444800" -H "X-Vc-Auth-Time: 4102444800" \
        -H "X-Vc-Amr: ext otp" -H "X-Vc-Session-Id: someone-elses" "http://127.0.0.1$1"
    sleep 0.2
    heard=$(cat /tmp/bridge.log)
    if [ "$heard" = "$2" ]; then echo "ok   $1: forged X-Vc-* emptied"; else fail "$1: the backend heard \"$heard\", expected \"$2\""; fi
}
forged /api/me/presence "anonymous|-|-|-|-|-|-"
forged "/api/public/changelog?forged=1" "-|-|-|-|-|-|-"

# Every API answer says the release the stack runs, from nginx alone; pages don't
version() {   # version <path> <expected X-Clubroom-Version, empty for none>
    got=$(curl -s -o /dev/null -D - "http://127.0.0.1$1" | tr -d '\r' | sed -n 's/^[Xx]-[Cc]lubroom-[Vv]ersion: //p')
    if [ "$got" = "$2" ]; then echo "ok   $1 X-Clubroom-Version: \"$got\""; else fail "$1 X-Clubroom-Version: \"$got\", expected \"$2\""; fi
}
version /api/me "${APP_VERSION:-local}"
version /api/public/status "${APP_VERSION:-local}"
version / ""

moved() {   # moved <path>: Swagger UI's old links go to the app's API page (#1766), as a relative 301
    got=$(curl -s -o /dev/null -D - "http://127.0.0.1$1" | tr -d '\r' | awk 'NR==1{s=$2} tolower($1)=="location:"{l=$2} END{print s, l}')
    if [ "$got" = "301 /developers/api" ]; then echo "ok   $1 -> $got"; else fail "$1 -> \"$got\", expected \"301 /developers/api\""; fi
}
moved /swagger-ui.html
moved /swagger-ui/index.html
moved /swagger-ui/swagger-initializer.js
case $(curl -s "http://127.0.0.1/v3/api-docs/swagger-config" | head -c 200) in
    backend*) fail "/v3/api-docs/swagger-config still reaches a backend" ;;
    *) echo "ok   /v3/api-docs/swagger-config reaches no backend" ;;
esac

preview() {   # preview <user agent> <path> <expected start of the body>
    got=$(curl -s -A "$1" "http://127.0.0.1$2" | head -c 200)
    case $got in "$3"*) echo "ok   $2 for ${1%% *}: ${3:-the page}" ;; *) fail "$2 for $1: got \"$got\", expected \"$3…\"" ;; esac
}
preview "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)" /invite/abc123 "backend /api/public/invites/abc123/preview.html"
preview "WhatsApp/2.24.1 A"                                               /invite/abc123/ "backend /api/public/invites/abc123/preview.html"
preview "facebookexternalhit/1.1"                                         /invite/abc123 "backend /api/public/invites/abc123/preview.html"
preview "TelegramBot (like TwitterBot)"                                   /invite/abc123 "backend /api/public/invites/abc123/preview.html"
preview "Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5"  /invite/abc123 "backend /api/public/invites/abc123/preview.html"
preview "Mattermost-Bot/1.1"                                              /invite/abc123 "backend /api/public/invites/abc123/preview.html"
preview "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Discord/250.0" /invite/abc123 ""
preview "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0"                    /invite/abc123 ""
preview "Mozilla/5.0 (compatible; Discordbot/2.0)"                        /invite/abc123/extra ""

# Login attempts per IPv4 address and per IPv6 /64 (#1165): 1 + a burst of 5 pass, the 7th is refused (503, or 429
# once the login limit answers RATE_LIMITED, #1136). Sent to
# this container's own address, a trusted private one, so nginx takes the client from CF-Connecting-IP as in production.
self=$(hostname -i | cut -d' ' -f1)
login() { curl -s -o /dev/null -w '%{http_code}' -X POST -H "CF-Connecting-IP: $1" "http://$self/api/auth/login"; }
refused() { [ "$(login "$1")" = 429 ]; }      # EO-14 (#1136): limit_req_status 429, no longer nginx's 503
limited() {  # limited <label> <address for the 7th> <six addresses…>
    label=$1 seventh=$2; shift 2
    for a in "$@"; do ! refused "$a" || { fail "$label: $a refused within the burst"; return; }; done
    if refused "$seventh"; then echo "ok   $label: the 7th ($seventh) is refused"; else fail "$label: the 7th ($seventh) got through"; fi
}
passes() {   # passes <label> <address>
    if ! refused "$2"; then echo "ok   $1: $2 has its own count"; else fail "$1: $2 was refused"; fi
}
limited "IPv6 /64, short forms" 2001:db8:1:2:aaaa:bbbb:cccc:dddd \
    2001:db8:1:2::a1 2001:db8:1:2::a2 2001:db8:1:2::a3 2001:db8:1:2::a4 2001:db8:1:2:1::5 2001:db8:1:2:9:8:7:6
passes  "IPv6, the next /64" 2001:db8:1:3::1
limited "IPv6 /64 with zeros in it" 2001::5:1:2:3:4 \
    2001:0:0:5::1 2001:0:0:5::2 2001:0:0:5::3 2001:0:0:5:1::9 2001:0:0:5::4 2001:0:0:5::5
passes  "IPv6, a /64 of zeros next to it" 2001::6:1:2:3:4
limited "IPv4" 198.51.100.7 198.51.100.7 198.51.100.7 198.51.100.7 198.51.100.7 198.51.100.7 198.51.100.7
passes  "IPv4, the next address" 198.51.100.8

# EO-14, DZ-6 (#1136): 1 + a burst of 5 pass, so the 7th quick try is refused as a problem a person can read, with Retry-After
for i in 1 2 3 4 5 6; do login 198.51.100.20 >/dev/null; done
curl -s -D /tmp/h -o /tmp/b -X POST -H "CF-Connecting-IP: 198.51.100.20" "http://$self/api/auth/login"
headers=$(tr -d '\r' < /tmp/h)
if echo "$headers" | head -1 | grep -q " 429" && echo "$headers" | grep -qi "^retry-after: 60$" && grep -q '"code":"LOGIN_RATE_LIMITED"' /tmp/b \
   && echo "$headers" | grep -qi "^content-type: application/problem+json"; then echo "ok   login: the 7th quick try is 429 LOGIN_RATE_LIMITED, Retry-After 60"
else fail "login 7th: $(echo "$headers" | head -1), $(cat /tmp/b)"; fi

# EF-4: a 503 the backend answers itself is passed on as it is, never swapped for the proxy's own
got=$(curl -s -w ' %{http_code}' "http://127.0.0.1/api/own-503")
if [ "$got" = "the backend's own 503 503" ]; then echo "ok   a backend's own 503 passes through"; else fail "a backend's 503 became: $got"; fi

# EF-4: the backends stop (the stub on 8080 goes; seaweedfs's stays). nginx's own 502 becomes a problem on /api and the
# updating page elsewhere; with the SPA, pages are this image's own, so / still answers 200 with its CSP.
sed -i '/^log_format vc_whoami/,$d' /etc/nginx/conf.d/zz-storage-stub.conf
nginx -s reload; sleep 1
curl -s -D /tmp/h -o /tmp/b "http://127.0.0.1/api/x"
headers=$(tr -d '\r' < /tmp/h)
if echo "$headers" | head -1 | grep -q " 503" && echo "$headers" | grep -qi "^retry-after: " \
   && echo "$headers" | grep -qi "^content-type: application/problem+json" && grep -q '"code":"SERVICE_UNAVAILABLE"' /tmp/b
then echo "ok   /api/x, backend stopped: 503 problem SERVICE_UNAVAILABLE with Retry-After"
else fail "/api/x, backend stopped: $(echo "$headers" | head -1), $(head -c 200 /tmp/b)"; fi
curl -s -D /tmp/h -o /tmp/b "http://127.0.0.1/"
headers=$(tr -d '\r' < /tmp/h)
csp=$(echo "$headers" | grep -ci "^content-security-policy: ")
if [ "${NEXT_PAGES:-}" = 1 ]; then         # the Next app is away too: the updating page, 503, with the CSP
    if echo "$headers" | head -1 | grep -q " 503" && grep -q "Clubroom is updating" /tmp/b && [ "$csp" = 1 ]
    then echo "ok   /, pages away: the updating page with its CSP"; else fail "/, pages away: $(echo "$headers" | head -1), CSP headers $csp"; fi
else
    if echo "$headers" | head -1 | grep -q " 200" && [ "$csp" = 1 ]; then echo "ok   /, backend stopped: the SPA, 200, with its CSP"
    else fail "/, backend stopped: $(echo "$headers" | head -1), CSP headers $csp"; fi
fi
# WG-1 (#1747): the updating page's own files come from this image, never the pages upstream that's away (with
# NEXT_PAGES=1 they came back as the updating page: no retry, always light, no logo)
for file in /updating.js /theme-init.js /logo.svg /favicon.svg; do
    got=$(curl -s -o /tmp/f -w '%{http_code}' "http://127.0.0.1$file")
    if [ "$got" = 200 ] && cmp -s /tmp/f "/usr/share/nginx/html$file"; then echo "ok   $file, pages away: the file itself"
    else fail "$file, pages away: $got, $(head -c 80 /tmp/f)"; fi
done
# The updating page and the API's problem keep the token pages' no-referrer (#1136): a token in the address must never
# leave in a Referer, whichever location answered
policy "/reset-password?token=x" "no-referrer"
policy "/api/x" "strict-origin-when-cross-origin"
exit $failed
