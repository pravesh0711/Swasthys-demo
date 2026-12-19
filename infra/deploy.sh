#!/usr/bin/env bash
# Build and deploy SWASTHYA to Google Cloud Run (asia-south1)
# Prerequisite: bash infra/setup.sh
# Usage: bash infra/deploy.sh
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-geminisprint26del-4685}"
REGION="${REGION:-asia-south1}"
APP_NAME="${APP_NAME:-swasthya}"
SERVICE_NAME="${SERVICE_NAME:-swasthya-web}"
AR_REPO="${AR_REPO:-${APP_NAME}-repo}"
RUNTIME_SA_EMAIL="${RUNTIME_SA_EMAIL:-swasthya-run-sa@${PROJECT_ID}.iam.gserviceaccount.com}"
BUCKET_NAME="${BUCKET_NAME:-${PROJECT_ID}-${APP_NAME}-records}"
IMAGE_TAG="${IMAGE_TAG:-$(date +%Y%m%d-%H%M%S)}"
IMAGE_URI="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/${SERVICE_NAME}:${IMAGE_TAG}"

echo "# 1. Build container image remotely using Cloud Build and push to Artifact Registry"
gcloud builds submit \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --tag="${IMAGE_URI}" \
  . \
  --quiet

echo ""
echo "# 2. Deploy container image to Cloud Run (scales to zero, dedicated least-privilege SA, Secret Manager)"
gcloud run deploy "${SERVICE_NAME}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --image="${IMAGE_URI}" \
  --service-account="${RUNTIME_SA_EMAIL}" \
  --port=8080 \
  --cpu=1 \
  --memory=512Mi \
  --min-instances=0 \
  --max-instances=2 \
  --no-invoker-iam-check \
  --set-env-vars="NODE_ENV=production,DB_MODE=firestore,BLOB_MODE=gcs,GCP_PROJECT_ID=${PROJECT_ID},GCS_BUCKET=${BUCKET_NAME},SEED_SAMPLE_DATA=true" \
  --set-secrets="QR_TOKEN_SECRET=swasthya-qr-secret:latest,SESSION_SECRET=swasthya-session-secret:latest,KYC_HASH_PEPPER=swasthya-kyc-pepper:latest,CRON_TOKEN=swasthya-cron-token:latest" \
  --quiet

echo ""
echo "# 3. Retrieve live Cloud Run public URL"
SERVICE_URL="$(gcloud run services describe "${SERVICE_NAME}" --project="${PROJECT_ID}" --region="${REGION}" --format="value(status.url)")"
echo "Public URL: ${SERVICE_URL}"

echo ""
echo "# 4. Set APP_BASE_URL to the live Cloud Run URL"
gcloud run services update "${SERVICE_NAME}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --update-env-vars="APP_BASE_URL=${SERVICE_URL}" \
  --quiet

echo ""
echo "# 5. Live verification checks"
curl -fsS "${SERVICE_URL}/api/healthz"
echo ""
curl -fsS "${SERVICE_URL}/api/auth/sample-accounts"
echo ""
echo "Deployment verified at: ${SERVICE_URL}"
