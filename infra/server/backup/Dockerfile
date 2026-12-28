# The nightly backup. Built on the database's own image, so pg_dump always fits its version.
FROM pgvector/pgvector:1.0.0-pg18
RUN apt-get update \
 && apt-get install -y --no-install-recommends age rclone ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && install -d -o postgres -g postgres /backups
COPY --chmod=755 backup.sh loop.sh restore.sh /usr/local/bin/
USER postgres
WORKDIR /backups
ENTRYPOINT []
CMD ["loop.sh"]
