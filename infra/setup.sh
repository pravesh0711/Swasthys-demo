#!/usr/bin/env bash
# Idempotent Google Cloud bootstrap script for SWASTHYA (Powered by OriginStack.ai)
# Usage: bash infra/setup.sh
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-geminisprint26del-4685}"
REGION="${REGION:-asia-south1}"
APP_NAME="${APP_NAME:-swasthya}"
RUNTIME_SA_NAME="${RUNTIME_SA_NAME:-swasthya-run-sa}"
SCHEDULER_SA_NAME="${SCHEDULER_SA_NAME:-swasthya-cron-sa}"
RUNTIME_SA_EMAIL="${RUNTIME_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
SCHEDULER_SA_EMAIL="${SCHEDULER_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
BUCKET_NAME="${BUCKET_NAME:-${PROJECT_ID}-${APP_NAME}-records}"
AR_REPO="${AR_REPO:-${APP_NAME}-repo}"
BUDGET_USD="${BUDGET_USD:-5.00USD}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

run_step() {
  local comment="$1"
  shift
  echo ""
  echo "# ${comment}"
  echo "+ $*"
  "$@"
}

generate_hex_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))"
  fi
}

# 1. Set default project and Cloud Run region in gcloud CLI config
run_step "Set active gcloud project to ${PROJECT_ID}" \
  gcloud config set project "${PROJECT_ID}" --quiet
run_step "Set default Cloud Run region to ${REGION}" \
  gcloud config set run/region "${REGION}" --quiet

# 2. Enable required Google Cloud APIs (idempotent)
run_step "Enable Cloud Run, Artifact Registry, Cloud Build, Firestore, Storage, Secret Manager, Scheduler, Logging, Monitoring, and Billing APIs" \
  gcloud services enable \
    run.googleapis.com \
    artifactregistry.googleapis.com \
    cloudbuild.googleapis.com \
    firestore.googleapis.com \
    storage.googleapis.com \
    secretmanager.googleapis.com \
    cloudscheduler.googleapis.com \
    logging.googleapis.com \
    monitoring.googleapis.com \
    cloudbilling.googleapis.com \
    billingbudgets.googleapis.com \
    --project="${PROJECT_ID}" --quiet

# 3. Create dedicated least-privilege service accounts (never use default compute SA)
if ! gcloud iam service-accounts describe "${RUNTIME_SA_EMAIL}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_step "Create dedicated Cloud Run runtime service account ${RUNTIME_SA_EMAIL}" \
    gcloud iam service-accounts create "${RUNTIME_SA_NAME}" \
      --project="${PROJECT_ID}" \
      --display-name="SWASTHYA Cloud Run Runtime SA" \
      --description="Least-privilege runtime identity for SWASTHYA web/API service" \
      --quiet
else
  echo "# Runtime service account ${RUNTIME_SA_EMAIL} already exists; skipping create"
fi

if ! gcloud iam service-accounts describe "${SCHEDULER_SA_EMAIL}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_step "Create dedicated Cloud Scheduler service account ${SCHEDULER_SA_EMAIL}" \
    gcloud iam service-accounts create "${SCHEDULER_SA_NAME}" \
      --project="${PROJECT_ID}" \
      --display-name="SWASTHYA Cloud Scheduler SA" \
      --description="OIDC invoker identity for scheduled consent expiry and idle compression" \
      --quiet
else
  echo "# Scheduler service account ${SCHEDULER_SA_EMAIL} already exists; skipping create"
fi

# 4. Bind project-level least-privilege roles to the runtime SA (Firestore, Logging, Metrics)
for role in "roles/datastore.user" "roles/logging.logWriter" "roles/monitoring.metricWriter"; do
  echo ""
  echo "# Grant ${role} on project ${PROJECT_ID} to ${RUNTIME_SA_EMAIL}"
  if ! gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
    --member="serviceAccount:${RUNTIME_SA_EMAIL}" \
    --role="${role}" \
    --condition=None \
    --quiet; then
    echo "# WARNING: Unable to modify project-level IAM for ${role} (requires Project IAM Admin / Owner)."
    echo "# Ask a Project Owner to run: gcloud projects add-iam-policy-binding ${PROJECT_ID} --member=serviceAccount:${RUNTIME_SA_EMAIL} --role=${role} --condition=None"
  fi
done

# 5. Create private Cloud Storage bucket in asia-south1 and bind runtime SA at bucket scope
if ! gcloud storage buckets describe "gs://${BUCKET_NAME}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_step "Create private GCS bucket gs://${BUCKET_NAME} in ${REGION} with UBLA and Public Access Prevention" \
    gcloud storage buckets create "gs://${BUCKET_NAME}" \
      --project="${PROJECT_ID}" \
      --location="${REGION}" \
      --default-storage-class=standard \
      --uniform-bucket-level-access \
      --public-access-prevention \
      --quiet
else
  echo "# Bucket gs://${BUCKET_NAME} already exists; skipping create"
fi

run_step "Grant runtime SA objectAdmin on bucket gs://${BUCKET_NAME} only" \
  gcloud storage buckets add-iam-policy-binding "gs://${BUCKET_NAME}" \
    --project="${PROJECT_ID}" \
    --member="serviceAccount:${RUNTIME_SA_EMAIL}" \
    --role="roles/storage.objectAdmin" \
    --quiet

# 6. Create Cloud Firestore Native database in asia-south1
if ! gcloud firestore databases describe --database="(default)" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_step "Create Firestore Native database (default) in ${REGION}" \
    gcloud firestore databases create \
      --project="${PROJECT_ID}" \
      --location="${REGION}" \
      --type=firestore-native \
      --quiet
else
  echo "# Firestore database (default) already exists; skipping create"
fi

# 7. Create Secret Manager secrets and populate an initial version if none exists
for secret_name in "swasthya-qr-secret" "swasthya-session-secret" "swasthya-kyc-pepper" "swasthya-cron-token"; do
  if ! gcloud secrets describe "${secret_name}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
    run_step "Create Secret Manager secret ${secret_name}" \
      gcloud secrets create "${secret_name}" \
        --project="${PROJECT_ID}" \
        --replication-policy=automatic \
        --quiet
  else
    echo "# Secret ${secret_name} already exists; skipping create"
  fi

  existing_version="$(gcloud secrets versions list "${secret_name}" --project="${PROJECT_ID}" --limit=1 --format="value(name)" 2>/dev/null || true)"
  if [ -z "${existing_version}" ]; then
    echo "# Add initial random 256-bit secret version to ${secret_name}"
    printf "%s" "$(generate_hex_secret)" | gcloud secrets versions add "${secret_name}" --project="${PROJECT_ID}" --data-file=- --quiet
  else
    echo "# Secret ${secret_name} already has an active version; skipping version add"
  fi

  run_step "Grant runtime SA secretAccessor on ${secret_name}" \
    gcloud secrets add-iam-policy-binding "${secret_name}" \
      --project="${PROJECT_ID}" \
      --member="serviceAccount:${RUNTIME_SA_EMAIL}" \
      --role="roles/secretmanager.secretAccessor" \
      --quiet
done

# 8. Create Artifact Registry Docker repository in asia-south1 and apply cleanup policy to stay in 0.5 GB free tier
if ! gcloud artifacts repositories describe "${AR_REPO}" --location="${REGION}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_step "Create Artifact Registry Docker repository ${AR_REPO} in ${REGION}" \
    gcloud artifacts repositories create "${AR_REPO}" \
      --project="${PROJECT_ID}" \
      --location="${REGION}" \
      --repository-format=docker \
      --description="SWASTHYA container images" \
      --quiet
else
  echo "# Artifact Registry repo ${AR_REPO} already exists; skipping create"
fi

run_step "Apply Artifact Registry cleanup policy (keep 3 most recent versions, prune untagged >1 day)" \
  gcloud artifacts repositories set-cleanup-policies "${AR_REPO}" \
    --project="${PROJECT_ID}" \
    --location="${REGION}" \
    --policy="${SCRIPT_DIR}/ar-cleanup-policy.json" \
    --quiet

# 9. Create $5.00 USD monthly budget alert at 50%, 90%, and 100% thresholds
BILLING_ACCOUNT_FULL="$(gcloud billing projects describe "${PROJECT_ID}" --format="value(billingAccountName)" 2>/dev/null || true)"
if [ -n "${BILLING_ACCOUNT_FULL}" ]; then
  BILLING_ACCOUNT_ID="${BILLING_ACCOUNT_FULL#billingAccounts/}"
  EXISTING_BUDGET="$(gcloud billing budgets list --billing-account="${BILLING_ACCOUNT_ID}" --filter="displayName:SWASTHYA Monthly Cap" --limit=1 --format="value(name)" 2>/dev/null || true)"
  if [ -z "${EXISTING_BUDGET}" ]; then
    run_step "Create monthly budget alert (${BUDGET_USD} cap at 50%, 90%, 100%) on billing account ${BILLING_ACCOUNT_ID}" \
      gcloud billing budgets create \
        --billing-account="${BILLING_ACCOUNT_ID}" \
        --display-name="SWASTHYA Monthly Cap" \
        --budget-amount="${BUDGET_USD}" \
        --calendar-period=month \
        --filter-projects="projects/${PROJECT_ID}" \
        --threshold-rule=percent=0.50 \
        --threshold-rule=percent=0.90 \
        --threshold-rule=percent=1.00 \
        --quiet
  else
    echo "# Budget 'SWASTHYA Monthly Cap' already exists; skipping create"
  fi
else
  echo "# WARNING: No billing account found via gcloud billing projects describe ${PROJECT_ID}; create the budget alert manually in Cloud Billing."
fi

echo ""
echo "Bootstrap complete for project=${PROJECT_ID}, region=${REGION}."
echo "Runtime SA:   ${RUNTIME_SA_EMAIL}"
echo "Scheduler SA: ${SCHEDULER_SA_EMAIL}"
echo "Bucket:       gs://${BUCKET_NAME}"
echo "AR Repo:      ${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}"
