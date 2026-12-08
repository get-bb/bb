# Telemetry database

A single ClickHouse server that keeps every telemetry event the Worker in
`apps/telemetry` accepts. PostHog still gets what it got before, minus the
per-thread and per-message events; ClickHouse gets everything.

```
bb server ──▶ Worker (getbb.app/api/telemetry/v1/batch) ──▶ PostHog
                              │
                              └──▶ ClickHouse (telemetry-db.getbb.app)
                                        ▲
                     Cloudflare Queue ──┘  only for batches ClickHouse refused
```

The Worker answers the bb server from PostHog's result alone, then writes the
batch to ClickHouse in the background. A batch ClickHouse does not take goes to
the `bb-telemetry-clickhouse-retry` queue and is tried again every five minutes
for about eight hours, then moved to `bb-telemetry-clickhouse-dead`. Rows are
keyed by event id, so a batch written twice is stored once.

## What runs where

| Piece    | Where                                                                   |
| -------- | ----------------------------------------------------------------------- |
| Droplet  | DigitalOcean `bb-telemetry-db`, project `bb-telemetry`, Ubuntu 26.04    |
| Services | Docker Compose in `/opt/bb-telemetry-db`: ClickHouse 26.8 LTS and Caddy |
| Address  | `https://telemetry-db.getbb.app`, DNS only, certificate from Caddy      |
| Secrets  | `/opt/bb-telemetry-db/.env` on the droplet, written on the first deploy |
| Data     | Docker volume `bb-telemetry-db_clickhouse-data`                         |
| Backups  | R2 bucket `bb-telemetry-backups`, every night                           |

Only ports 22, 80 and 443 are open. Three users exist:

| User      | Reaches it from | May                            |
| --------- | --------------- | ------------------------------ |
| `ingest`  | anywhere        | insert into `telemetry.events` |
| `reader`  | anywhere        | select from `telemetry.*`      |
| `default` | the droplet     | everything                     |

## Changing it

Everything here is applied by `deploy.sh`, which copies this directory to the
droplet and runs `apply.sh` there. Both can be run any number of times.
`.github/workflows/deploy-telemetry-db.yml` runs it on every merge to `main`
that touches this directory.

- **Schema**: add `migrations/000N_name.sql`. Each file runs once, in order.
  A new field the bb server sends needs no migration: it is already in the
  `properties` or `common` JSON. Add a `MATERIALIZED` column when a field is
  queried often.
- **ClickHouse settings**: `clickhouse/config.d` (the server restarts) and
  `clickhouse/users.d` (picked up without a restart).
- **ClickHouse version**: the image tag in `compose.yaml`. The droplet pulls
  new patch releases of that tag every Sunday.

To run it by hand:

```sh
TELEMETRY_DB_SSH_OPTIONS="-i ~/.config/bb-telemetry-db/id_ed25519" ./deploy.sh
```

## Reading the data

```sh
curl https://telemetry-db.getbb.app/ \
  -H "X-ClickHouse-User: reader" -H "X-ClickHouse-Key: $READER_PASSWORD" \
  --data-binary "SELECT toDate(timestamp) AS day, uniqExact(id) AS messages
                 FROM telemetry.events
                 WHERE event = 'user_message_sent' AND timestamp > now() - INTERVAL 7 DAY
                 GROUP BY day ORDER BY day"
```

A batch written twice stays as two rows until ClickHouse merges them, which is
rare: it takes a retry of a write that had in fact arrived. `count()` is right
for charts. For an exact number read `FROM telemetry.events FINAL`, or use
`uniqExact(id)` over a short range (over a month of events it needs about
700 MB of memory).

## Backups

`backup.sh` runs every night at 07:00 UTC and writes `telemetry.events` to the
R2 bucket `bb-telemetry-backups`: a full backup (`full-…`) when the last one is
more than six and a half days old, otherwise only what changed since that full
backup (`incr-…`). The bucket deletes files after 22 days, so two to three
weeks of nightly backups are kept. The droplet's R2 key reaches that bucket
only.

To restore, on the droplet in `/opt/bb-telemetry-db`:

```sh
./restore.sh                                  # lists the backups in the bucket
./restore.sh incr-20261210T0703Z              # into telemetry.events
./restore.sh incr-20261210T0703Z telemetry.x  # into a table beside it, to look first
```

Restoring an `incr-…` backup also reads the full backup it was built on. On a
new droplet, run `deploy.sh`, put the two `BACKUP_S3_…` lines in `.env`, run
`apply.sh`, then `restore.sh`. Nothing else on the droplet needs saving: the
rest is this directory.

## What looks after itself

- Ubuntu installs security updates daily and reboots at 08:30 UTC when one
  needs it. Batches sent meanwhile wait in the queue.
- ClickHouse and Caddy restart with the droplet and after a crash.
- Caddy renews the certificate.
- DigitalOcean emails when the disk passes 75%, or memory 90% or CPU 85% for
  30 minutes.
- `.github/workflows/telemetry-db-health.yml` runs `health.sh` every six hours
  and fails when no event arrived in three hours, the disk is over 70% full, or
  the last backup finished more than 36 hours ago.

## How big it needs to be

Measured on the 2 vCPU, 4 GB, 80 GB droplet in December 2026 with made-up
events shaped like bb's. "Today" is 620,000 events a day arriving in 4 batches
a second.

| Load            | Droplet CPU | Outcome                                  |
| --------------- | ----------- | ---------------------------------------- |
| Today           | 8%          | every batch stored, 0.2 s per write      |
| 10 times today  | 20%         | every batch stored                       |
| 40 times today  | 62%         | every batch stored, 1.3 s per write      |
| 60 times today  | 70%         | 3 writes in 10,800 refused for memory    |
| 100 times today | 95%         | most writes time out and go to the queue |

An event takes 55 bytes on disk, so a month of today's events is 1 GB. With 30
days loaded (19 million rows), a query over one day takes 0.1 s and a query
over all 30 days takes 1 to 5 s.

To make it bigger, resize the droplet in DigitalOcean (power off, resize, power
on). Nothing here depends on its size: ClickHouse takes 70% of whatever memory
it finds. Pick "CPU and RAM only" to be able to go back down; a larger disk
cannot shrink.

## Secrets it needs

| Where                    | Name                                                     | What                                                                                                           |
| ------------------------ | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| GitHub Actions           | `TELEMETRY_CLICKHOUSE_PASSWORD`                          | `CLICKHOUSE_INGEST_PASSWORD` in `.env`; every Worker deploy sets it as the Worker secret `CLICKHOUSE_PASSWORD` |
| GitHub Actions           | `TELEMETRY_DB_SSH_KEY`                                   | private key allowed to log in as root                                                                          |
| GitHub Actions           | `TELEMETRY_DB_KNOWN_HOSTS`                               | the droplet's host key line                                                                                    |
| GitHub Actions, optional | `TELEMETRY_DB_READER_PASSWORD`                           | `CLICKHOUSE_READER_PASSWORD` in `.env`                                                                         |
| Droplet `.env`           | `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | R2 key for `bb-telemetry-backups` only                                                                         |

A Worker that has never been given `CLICKHOUSE_PASSWORD` writes to PostHog only.
