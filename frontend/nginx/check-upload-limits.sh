#!/bin/sh
# Upload limits through the proxy (#1152): runs inside the proxy image, with seaweedfs pointing at 127.0.0.1.
# A stub answers 200 for the storage, so each PUT shows only what nginx itself lets through.
# Public images are up to 10 MiB (media.limits.image), private video up to 90 MiB; the server-wide 1 MB must not apply.
set -eu
cat > /etc/nginx/conf.d/zz-storage-stub.conf <<'CONF'
server {
    listen 8333;
    client_max_body_size 0;
    location / { return 200; }
}
CONF
/docker-entrypoint.sh nginx >/dev/null 2>&1
head -c 2097152 /dev/zero > /tmp/2m
head -c 10485760 /dev/zero > /tmp/10m
head -c 12582912 /dev/zero > /tmp/12m
failed=0
expect() {   # expect <status> <path> <file>
    got=$(curl -s -o /dev/null -w '%{http_code}' -X PUT --data-binary "@$3" "http://127.0.0.1$2")
    if [ "$got" = "$1" ]; then echo "ok   PUT $(basename "$3") $2 -> $got"
    else echo "FAIL PUT $(basename "$3") $2 -> $got, expected $1"; failed=1; fi
}
expect 200 /media-public/club_avatar/x  /tmp/2m      # a phone photo
expect 200 /media-public/club_banner/x  /tmp/10m     # the largest image allowed
expect 413 /media-public/club_banner/x  /tmp/12m     # over the image limit: refused before storage
expect 200 /media-private/post_attachment/x /tmp/12m
expect 413 /api/me                      /tmp/2m      # everything else keeps 1 MB
exit $failed
