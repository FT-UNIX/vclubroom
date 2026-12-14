# Server logs: journald, 14 days

Every Clubroom container logs to the host's journal (the `journald` logging driver in `compose.prod.yaml`), and the
journal keeps 14 days, which is what /privacy promises (#1567, owner decision U-300 A).

## Once, on the server (as root)

```sh
install -D -m 0644 deploy/journald/clubroom.conf /etc/systemd/journald.conf.d/clubroom.conf
systemctl restart systemd-journald
journalctl --disk-usage            # how much the journal holds now
```

`MaxRetentionSec=14day` drops entries older than 14 days; `SystemMaxUse=2G` caps the journal's size so a noisy day
can't fill the disk (the oldest entries go first). The containers switch to journald the next time they are created,
so the first `deploy/deploy.sh` after this change does it: no separate step.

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
