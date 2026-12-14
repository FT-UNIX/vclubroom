# Server logs: journald, 14 days

Every Clubroom container logs to the host's journal (the `journald` logging driver in `compose.prod.yaml`), and the
journal keeps them for up to 14 days, which is what /privacy promises (#1567, owner decision U-300 A): the size cap
can drop the oldest entries sooner on a very busy fortnight, never keep them longer.

## Once, on the server (as root)

```sh
install -D -m 0644 deploy/journald/clubroom.conf /etc/systemd/journald.conf.d/clubroom.conf
systemctl restart systemd-journald
journalctl --disk-usage            # how much the journal holds now
```

`MaxRetentionSec=14day` drops entries older than 14 days; `SystemMaxUse=2G` caps the journal's size so a noisy day
can't fill the disk (the oldest entries go first, even before 14 days). `RateLimitIntervalSec`/`RateLimitBurst` are
raised because every container's lines come through docker.service and share its rate limit.

**Who can read them.** Persistent journal files are readable by the `systemd-journal` and `adm` groups, and a stack
trace can carry an email address or a login. Check who is in them, and keep the deploy user out unless they're meant
to read the app's logs:

```sh
getent group systemd-journal adm
```

## Which containers switch when

A container uses journald once it is created again:

- The app's services (backend, backend-rs-*, proxy, frontend) are created anew by every `deploy/deploy.sh`.
- **postgres** is recreated by the first deploy after this change, because its settings changed: the database
  restarts once, for a few seconds, mid-deploy. Deploy when a short pause is fine.
- **redis, seaweedfs, forgejo, cloudflared and mailpit** aren't touched by a deploy. Until they're recreated they keep
  Docker's own log files. To switch them now (each restarts briefly):

  ```sh
  docker compose -p <project> -f compose.yaml -f compose.prod.yaml up -d --no-build redis seaweedfs forgejo cloudflared mailpit
  ```

## Reading logs

Each container's entries carry the tag `clubroom/<container name>`:

```sh
docker compose -p <project> logs --since 1h backend          # still works: docker reads the journal back
journalctl CONTAINER_TAG=clubroom/<container> --since "1 hour ago"
journalctl CONTAINER_TAG=clubroom/<container> -f              # follow
journalctl -t clubroom/<container> -p err --since today       # errors only
docker ps --format '{{.Names}}'                               # the container names
```

Logs written before the switch stay in Docker's own files until those containers are removed.
