#!/usr/bin/env bash
# Writes deploy/seaweedfs/s3.prod.json from S3_ACCESS_KEY / S3_SECRET_KEY in .env (deploy.sh runs it).
# compose.prod.yaml mounts that file instead of the committed s3.json, whose default secret is public on GitHub:
# with it, anyone could sign uploads or deletions through the demo's /media-* paths.
set -euo pipefail
cd "$(dirname "$0")/../.."                    # → the repository root
value() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -E 's/^"(.*)"$/\1/'; }
access=$(value S3_ACCESS_KEY); secret=$(value S3_SECRET_KEY)
if [ -z "$access" ] || [ -z "$secret" ]; then echo "S3_ACCESS_KEY and S3_SECRET_KEY must be set in .env" >&2; exit 1; fi
if [ "$secret" = "change-me-s3-secret" ]; then echo "S3_SECRET_KEY is still the public default: generate one (openssl rand -hex 24)" >&2; exit 1; fi
if [[ ! "$access$secret" =~ ^[A-Za-z0-9._-]+$ ]]; then echo "Use only letters, digits, '.', '_' and '-' in the S3 keys" >&2; exit 1; fi
umask 077
cat > deploy/seaweedfs/s3.prod.json <<JSON
{
  "identities": [
    {
      "name": "vclubroom-backend",
      "credentials": [{ "accessKey": "$access", "secretKey": "$secret" }],
      "actions": ["Admin", "Read", "Write", "List", "Tagging"]
    },
    {
      "name": "anonymous",
      "actions": ["Read:media-public"]
    }
  ]
}
JSON
# #1547: readable by the SeaweedFS container's user only. Its entrypoint drops to seaweed (uid 1000), so the file is
# 600 when it can be that uid's: written by uid 1000 (the deploy user on our servers), or chowned by root. Otherwise it
# stays world-readable (any local user could read the secret) and says so in the system log only: deploy.sh shows
# this script's output, and its output mustn't change.
file=deploy/seaweedfs/s3.prod.json
if [ "$(id -u)" = 1000 ] || chown 1000:1000 "$file" 2>/dev/null; then
  chmod 600 "$file"
else
  chmod 644 "$file"
  logger -t clubroom-deploy "$file is readable by every local user: run render-s3-config.sh as uid 1000 (or root)" 2>/dev/null || true
fi
echo "wrote $file"
