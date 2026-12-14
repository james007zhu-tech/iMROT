#!/bin/sh
# Nightly copy of the database and the uploaded files (cron on the server: 30 2 * * * sh /opt/dcit/imrot/deploy/backup.sh).
# Kept on the separate disk (/data/backups): the database 30 days, the files 14 (they are large). An off-site copy is still to be arranged.
cd /opt/dcit/imrot || exit 1
B="${BACKUP_DIR:-/data/backups}"; U="${UPLOADS_HOST:-/data/uploads}"
mkdir -p "$B"
S=$(date +%Y%m%d-%H%M)
docker compose -f docker-compose.aws.yml exec -T db pg_dump -U dcit -d dcit_os -Fc </dev/null > "$B/db-$S.dump.part" && mv "$B/db-$S.dump.part" "$B/db-$S.dump"
tar -czf "$B/uploads-$S.tgz.part" --exclude="jdy-*" -C "$U" . 2>/dev/null && mv "$B/uploads-$S.tgz.part" "$B/uploads-$S.tgz"
ls -t "$B"/db-*.dump 2>/dev/null | tail -n +31 | xargs -r rm -f
ls -t "$B"/uploads-*.tgz 2>/dev/null | tail -n +15 | xargs -r rm -f
