#!/bin/sh
set -eu

BUCKET="${S3_BUCKET:-audio-clipper}"
ACCESS_KEY="${S3_ACCESS_KEY_ID:-minioadmin}"
SECRET_KEY="${S3_SECRET_ACCESS_KEY:-minioadmin_dev_password}"
RETENTION_DAYS="${RETENTION_DAYS:-7}"

echo "[minio-init] Configuring mc alias for http://minio:9000..."
mc alias set local http://minio:9000 "${ACCESS_KEY}" "${SECRET_KEY}"

echo "[minio-init] Ensuring private bucket '${BUCKET}' exists..."
mc mb --ignore-existing "local/${BUCKET}"

# Enforce private access: all uploads, previews, and downloads use Presigned URLs.
mc anonymous set none "local/${BUCKET}"

# Safety-net object lifecycle expiration matching application retention policy.
echo "[minio-init] Applying ${RETENTION_DAYS}-day lifecycle expiration rule..."
mc ilm rule rm --all --force "local/${BUCKET}" >/dev/null 2>&1 || true
mc ilm rule add --expire-days "${RETENTION_DAYS}" "local/${BUCKET}"

echo "[minio-init] Bucket '${BUCKET}' is ready (private + ${RETENTION_DAYS}d retention)."
