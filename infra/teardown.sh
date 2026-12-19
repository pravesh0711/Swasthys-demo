#!/usr/bin/env bash
# Safe teardown script for SWASTHYA GCP resources
# Usage: CONFIRM_TEARDOWN=YES bash infra/teardown.sh
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-geminisprint26del-4685}"
REGION="${REGION:-asia-south1}"
APP_NAME="${APP_NAME:-swasthya}"
SERVICE_NAME="${SERVICE_NAME:-swasthya-web}"
AR_REPO="${AR_REPO:-${APP_NAME}-repo}"
BUCKET_NAME="${BUCKET_NAME:-${PROJECT_ID}-${APP_NAME}-records}"
RUNTIME_SA_EMAIL="${RUNTIME_SA_NAME:-swasthya-run-sa}@${PROJECT_ID}.iam.gserviceaccount.com"
SCHEDULER_SA_EMAIL="${SCHEDULER_SA_NAME:-swasthya-cron-sa}@${PROJECT_ID}.iam.gserviceaccount.com"

if [ "${CONFIRM_TEARDOWN:-}" != "YES" ]; then
  echo "Refusing to delete resources without explicit confirmation."
  echo "Run: CONFIRM_TEARDOWN=YES bash infra/teardown.sh"
  exit 1
fi

echo "# 1. Delete Cloud Scheduler jobs"
for job in swasthya-expire-consents swasthya-compress-idle; do
  gcloud scheduler jobs delete "${job}" --location="${REGION}" --project="${PROJECT_ID}" --quiet || true
done

echo "# 2. Delete Cloud Run service"
gcloud run services delete "${SERVICE_NAME}" --region="${REGION}" --project="${PROJECT_ID}" --quiet || true

echo "# 3. Delete Artifact Registry repository"
gcloud artifacts repositories delete "${AR_REPO}" --location="${REGION}" --project="${PROJECT_ID}" --quiet || true

echo "# 4. Delete GCS bucket and all medical record objects (irreversible)"
gcloud storage rm -r "gs://${BUCKET_NAME}" --project="${PROJECT_ID}" --quiet || true

echo "# 5. Delete Secret Manager secrets"
for secret_name in "swasthya-qr-secret" "swasthya-session-secret" "swasthya-kyc-pepper" "swasthya-cron-token"; do
  gcloud secrets delete "${secret_name}" --project="${PROJECT_ID}" --quiet || true
done

echo "# 6. Delete custom Service Accounts"
gcloud iam service-accounts delete "${RUNTIME_SA_EMAIL}" --project="${PROJECT_ID}" --quiet || true
gcloud iam service-accounts delete "${SCHEDULER_SA_EMAIL}" --project="${PROJECT_ID}" --quiet || true

echo "Teardown complete for ${APP_NAME} in ${PROJECT_ID}."
