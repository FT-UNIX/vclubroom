#!/usr/bin/env bash
# Backs up the production stack's data: the database (pg_dump), uploaded files (SeaweedFS) and the ticket tracker
# (Forgejo). Run it on the server, from the demo clone, by hand or daily from the systemd timer in deploy/systemd
# (#1544; installing it is in that unit's header). deploy.sh runs it before every deploy too.
# Each run writes BACKUP_DIR/<date-time>/ (removed again if the run fails) and deletes runs older than BACKUP_KEEP_DAYS
# (30 by default, U-208 A). Copy BACKUP_DIR off the server
# too: a backup on the same disk doesn't survive losing the server.
# It also keeps .env, encrypted with age (E66-S01): it holds the two-factor key, and without it nobody's authenticator
# works. Only the keys in deploy/backup-recipients.txt can read it; their private halves are held by the owner, off the
# server, and must be classic X25519 keys (age-keygen -pq=false) while the server's age is older than 1.3. Restoring:
# on the owner's machine, umask 077; age -d -i <their key file> -o env env.age; then copy that file to the clone as
# .env, chmod 600.
# Volume archives are kept BACKUP_VOLUME_KEEP_DAYS (7), the database dump and .env BACKUP_KEEP_DAYS (30): uploads are
# large, and older ones live in the off-server copy. A run first checks BACKUP_MIN_FREE_GB (5) is free.
set -euo pipefail
umask 077                                                  # the dump holds every account's email and password hash
cd "$(dirname "$0")/.."                                    # → the repository root
PROJECT=${BACKUP_PROJECT:-vclubroom-demo}                  # deploy.sh's project name
BACKUP_DIR=${BACKUP_DIR:-$HOME/vclubroom-backups}          # outside the clone: deploy.sh refuses a dirty one
KEEP_DAYS=${BACKUP_KEEP_DAYS:-30}                          # #1544 (U-208 A)
VOLUME_KEEP_DAYS=${BACKUP_VOLUME_KEEP_DAYS:-7}             # #1544: the big archives, shorter
MIN_FREE_GB=${BACKUP_MIN_FREE_GB:-5}                       # #1544: as deploy.sh's DEPLOY_MIN_FREE_GB
compose() { docker compose -p "$PROJECT" -f compose.yaml -f compose.prod.yaml "$@"; }

mkdir -p "$BACKUP_DIR"
# #1544: a backup that fills the disk takes the site down with it; check first, write nothing if short
avail_kb=$(df -Pk "$BACKUP_DIR" | awk 'NR == 2 { print $4 }')
if [ -z "$avail_kb" ] || [ "$avail_kb" -lt $((MIN_FREE_GB * 1024 * 1024)) ]; then
  echo "✖ Less than ${MIN_FREE_GB} GB free in $BACKUP_DIR: nothing was backed up." >&2
  exit 1
fi
out="$BACKUP_DIR/$(date +%F-%H%M%S)"
mkdir -p "$out"
trap '[ "$?" -eq 0 ] || { rm -rf "$out"; echo "✖ Backup failed: nothing kept from this run." >&2; }' EXIT
echo "Backing up $PROJECT into $out"

# The database, in pg_dump's custom format (pg_restore can restore all of it, or one table).
compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > "$out/database.dump"
[ -s "$out/database.dump" ] || { echo "✖ The database dump is empty." >&2; exit 1; }

# Volumes. `docker volume inspect` fails on a wrong name: `docker run -v` would create an empty volume and archive it.
# They're archived while the services run, so the copy isn't a snapshot: tar reads Forgejo's SQLite file over time.
# For a copy that's certainly clean, stop seaweedfs and forgejo around the run (09-deployment §12.1).
for volume in seaweed forgejo; do
  name="${PROJECT}_${volume}"
  docker volume inspect "$name" >/dev/null || { echo "✖ No volume $name: is $PROJECT running?" >&2; exit 1; }
  docker run --rm -v "$name":/data:ro -v "$out":/backup alpine tar czf "/backup/$volume.tar.gz" -C /data .
done

# .env, readable only with a recipient's private key. Until the recipients file names a key, it's skipped.
recipients=deploy/backup-recipients.txt
if grep -q '^age1' "$recipients" 2>/dev/null; then
  command -v age >/dev/null || { echo "✖ age isn't installed (apt install age): .env can't be backed up." >&2; exit 1; }
  age -R "$recipients" -o "$out/env.age" .env
  [ -s "$out/env.age" ] || { echo "✖ The encrypted .env is empty." >&2; exit 1; }
else
  echo ".env not backed up: no recipient in $recipients."
fi

ls -lh "$out"
# Only this script's own run folders (date +%F-%H%M%S): a mistyped BACKUP_DIR must not lose anything else.
runs='[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]'
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -mtime +"$KEEP_DAYS" -name "$runs" -exec rm -rf {} +
# #1544: the volume archives of runs older than VOLUME_KEEP_DAYS go; their dump and .env stay
find "$BACKUP_DIR" -mindepth 2 -maxdepth 2 -type f -mtime +"$VOLUME_KEEP_DAYS" -path "$BACKUP_DIR/$runs/*.tar.gz" -delete
echo "✓ Backup done"
