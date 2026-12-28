# 0002 — SeaweedFS instead of MinIO for local object storage

- **Status:** accepted
- **Date:** 2026-12-18
- **Phase:** 0

## Context

The plan called for MinIO as the S3-compatible store in Docker Compose (raw feed payloads,
article snapshots, proxied images, exports). MinIO's community edition stopped publishing
Docker images and binaries in October 2025, entered maintenance mode in December 2025, and
its repository was archived in 2026; `minio/minio` images are no longer pullable from
Docker Hub.

## Decision

Use **SeaweedFS** (Apache-2.0, actively maintained, single container, S3 API on port 8333)
in both Compose files. Application code talks only to the **S3 API** through a standard
S3 client, configured by `S3_ENDPOINT`, `S3_BUCKET`, and credentials. Nothing in the app
depends on SeaweedFS specifically.

## Consequences

- Production may use SeaweedFS on the VPS or any managed S3-compatible service with no
  code changes; the choice is revisited in Phase 10.
- Local SeaweedFS runs without S3 authentication. Phase 3 (first real use of object
  storage) adds an identities config so credentials are exercised locally too.
- Garage and RustFS were considered: Garage needs a cluster-layout bootstrap step, and
  RustFS is still young.
