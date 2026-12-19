#!/usr/bin/env bash
# Configure Cloud Scheduler maintenance jobs and Cloud Monitoring alerts for SWASTHYA
# Prerequisites: bash infra/setup.sh && bash infra/deploy.sh
# Usage: bash infra/operate.sh
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-geminisprint26del-4685}"
REGION="${REGION:-asia-south1}"
SERVICE_NAME="${SERVICE_NAME:-swasthya-web}"
SCHEDULER_SA_EMAIL="${SCHEDULER_SA_EMAIL:-swasthya-cron-sa@${PROJECT_ID}.iam.gserviceaccount.com}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

SERVICE_URL="$(gcloud run services describe "${SERVICE_NAME}" --project="${PROJECT_ID}" --region="${REGION}" --format="value(status.url)")"
if [ -z "${SERVICE_URL}" ]; then
  echo "ERROR: Could not resolve Cloud Run URL for ${SERVICE_NAME}. Deploy first with infra/deploy.sh."
  exit 1
fi

CRON_TOKEN_VALUE="$(gcloud secrets versions access latest --secret=swasthya-cron-token --project="${PROJECT_ID}")"

echo "# 1. Create/Update daily Cloud Scheduler job: expire stale consents (02:00 IST)"
if gcloud scheduler jobs describe swasthya-expire-consents --location="${REGION}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  echo "Job swasthya-expire-consents already exists; skipping create"
else
  gcloud scheduler jobs create http swasthya-expire-consents \
    --project="${PROJECT_ID}" \
    --location="${REGION}" \
    --schedule="0 2 * * *" \
    --time-zone="Asia/Kolkata" \
    --uri="${SERVICE_URL}/api/internal/cron/expire-consents" \
    --http-method=POST \
    --headers="Content-Type=application/json,x-cron-token=${CRON_TOKEN_VALUE}" \
    --oidc-service-account-email="${SCHEDULER_SA_EMAIL}" \
    --oidc-token-audience="${SERVICE_URL}" \
    --quiet
fi

echo "# 2. Create/Update daily Cloud Scheduler job: lossless idle compression (02:30 IST)"
if gcloud scheduler jobs describe swasthya-compress-idle --location="${REGION}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  echo "Job swasthya-compress-idle already exists; skipping create"
else
  gcloud scheduler jobs create http swasthya-compress-idle \
    --project="${PROJECT_ID}" \
    --location="${REGION}" \
    --schedule="30 2 * * *" \
    --time-zone="Asia/Kolkata" \
    --uri="${SERVICE_URL}/api/internal/cron/compress-idle" \
    --http-method=POST \
    --headers="Content-Type=application/json,x-cron-token=${CRON_TOKEN_VALUE}" \
    --oidc-service-account-email="${SCHEDULER_SA_EMAIL}" \
    --oidc-token-audience="${SERVICE_URL}" \
    --quiet
fi

echo "# 3. Create Cloud Monitoring Alert Policies (attach notification channels in Cloud Monitoring)"
gcloud monitoring policies create \
  --project="${PROJECT_ID}" \
  --policy-from-file="${SCRIPT_DIR}/alerts/cloud-run-5xx-policy.json" \
  --quiet

gcloud monitoring policies create \
  --project="${PROJECT_ID}" \
  --policy-from-file="${SCRIPT_DIR}/alerts/cloud-run-memory-policy.json" \
  --quiet

echo ""
echo "NOTE: No notification channels are attached to the alert policies yet."
echo "Create/attach an email notification channel in Cloud Monitoring so alerts notify you."
echo ""
echo "Useful log inspection command:"
echo "  gcloud logging read 'resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"${SERVICE_NAME}\"' --project=${PROJECT_ID} --limit=20"
