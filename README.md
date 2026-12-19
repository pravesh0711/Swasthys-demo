# SWASTHYA — Patient-Owned Health Records Platform

**Powered by OriginStack.ai**

SWASTHYA is a patient-owned digital health records web application designed for India. Patients hold a `SW-XXXX` Health ID with a signed QR card and downloadable PDF, control every medical record via explicit time-bound and purpose-scoped consent, inspect a tamper-evident hash-chained access log, manage a 1 GB storage quota with lossless compression for idle files, and claim hospital-created desk profiles.

> **Honesty & Roadmap Notice:** Planned integrations such as **FHIR**, **ABDM**, and **real SMS** are explicitly marked **Planned** in the UI and API.

---

## Architecture

* **Compute:** Google Cloud Run (`asia-south1`, scales to zero `min-instances=0`) running a Node.js 22 web + REST API service.
* **Database:** Google Cloud Firestore Native (`asia-south1`) storing users, `SW-XXXX` profiles, records metadata, granular consents, hash-chained audit logs, durable email jobs, and template configs.
* **Object Storage:** Private Google Cloud Storage bucket (`asia-south1`, UBLA + Public Access Prevention) storing uploaded reports, lossless-compressed idle files, and generated PDFs.
* **Secrets:** Google Secret Manager (`swasthya-qr-secret`, `swasthya-session-secret`, `swasthya-kyc-pepper`, `swasthya-cron-token`).
* **CI/CD & Observability:** Artifact Registry (`asia-south1`, cleanup policy keeps latest 3 images), Cloud Build, Cloud Logging, Cloud Monitoring, and a $5.00/month Billing Budget alert (50%, 90%, 100%).

---

## Phase 2 — Bootstrap Infrastructure (`infra/setup.sh`)

Prerequisites:
* Google Cloud CLI (`gcloud`) authenticated (`gcloud auth login`) with permissions on project `geminisprint26del-4685` and its linked billing account.

Run the idempotent bootstrap script:

```bash
chmod +x infra/setup.sh
bash infra/setup.sh
```

Override defaults if needed:

```bash
PROJECT_ID=geminisprint26del-4685 REGION=asia-south1 bash infra/setup.sh
```

---

## Local Setup & Run (Phase 3)

```bash
cp .env.example .env
npm install
npm start
```

Open `http://localhost:8080` in your browser.

### Sample Accounts (Seeded Automatically When Empty)
All demo accounts are explicitly labelled **Sample** and share password `SampleUser@2026`:
* **Patient (Sample):** `patient.sample@swasthya.org` (Health ID `SW-4821`)
* **Hospital (Sample):** `hospital.sample@swasthya.org` (`Arogya Care Hospital (Sample)`)
* **Insurer (Sample):** `insurer.sample@swasthya.org` (`Suraksha Health Insurance (Sample)`)
* **Super Admin (Sample):** `admin.sample@swasthya.org`

### Main User Flows to Walk Through
1. **Patient Flow:** Sign in as Sample Patient -> View `SW-4821` Health Card, QR, and download PDF -> Upload a record -> Approve/Narrow/Revoke the pending Insurer consent request -> Inspect hash-chained Access History -> Check 1 GB storage bar & trigger lossless compression -> Export JSON data.
2. **Hospital Desk + `/claim` Flow:** Sign in as Sample Hospital -> Search `SW-4821` (sees only own uploads unless consented) -> Create a new `Pending` patient profile with last 4 Aadhaar/PAN digits -> Sign in as Sample Super Admin -> Approve the `Pending` profile -> Visit `/claim` -> Enter the `SW-XXXX` Health ID, last 4 digits, email, and new password -> Verify mailbox to trigger Health Card PDF email delivery.
3. **Insurer Flow:** Sign in as Sample Insurer -> Request consent for `SW-4821` -> After approval, view & download approved documents; after patient revocation, confirm access is cut immediately.
4. **Admin Email Panel:** Sign in as Sample Super Admin -> View email totals, logs, retry/resend actions, toggle templates on/off, and inspect safe previews (real verification links redacted).

## Testing (Phase 4)

Run the automated test suite (Node built-in test runner):

```bash
npm test
```

Covers:
1. Brand, green-and-white zero-blue CSS check, honesty labels (`Planned`), and strict 4-role enforcement (no doctor/provider role).
2. Registration mailbox-verification gating before Health Card PDF delivery, plus `SW-XXXX` QR & PDF generation.
3. Zero-trust consent enforcement: hospitals see only own uploads unless consented; insurer narrowing, immediate revocation, and auto-expiry.
4. Hospital desk `Pending` onboarding (rejects full Aadhaar/PAN, hashes last 4 only), Super Admin approval, and `/claim` verification.
5. Login alert per-device dedupe, admin email delivery totals/retry/resend/template toggles, safe token-redacted previews, and tamper-evident audit hash chain verification.
6. Lossless idle compression (`gzip`), self-service JSON export, and account deletion.

## Deployment (Phase 5)

Prerequisites:
* Run `bash infra/setup.sh` once to enable APIs, create `swasthya-run-sa`, Firestore Native, GCS bucket, Secret Manager secrets, Artifact Registry repository, and the `$5` budget alert.

Build and deploy to Cloud Run (`asia-south1`):

```bash
bash infra/deploy.sh
```

Verify live endpoints:

```bash
SERVICE_URL="$(gcloud run services describe swasthya-web --project=geminisprint26del-4685 --region=asia-south1 --format='value(status.url)')"
curl -fsS "${SERVICE_URL}/api/healthz"
curl -fsS "${SERVICE_URL}/api/auth/sample-accounts"
```

## Operations, CI/CD & Teardown (Phase 6)

* **CI/CD (`cloudbuild.yaml`):** Runs `npm ci && npm test`, builds & pushes the container image to `asia-south1-docker.pkg.dev/$PROJECT_ID/swasthya-repo/swasthya-web`, and deploys to Cloud Run with Secret Manager bindings.
* **Scheduled Maintenance & Alerts (`infra/operate.sh`):**
  ```bash
  bash infra/operate.sh
  ```
  Creates two free-tier Cloud Scheduler jobs (`swasthya-expire-consents` at 02:00 IST and `swasthya-compress-idle` at 02:30 IST) and two Cloud Monitoring PromQL policies ([cloud-run-5xx-policy.json](infra/alerts/cloud-run-5xx-policy.json), [cloud-run-memory-policy.json](infra/alerts/cloud-run-memory-policy.json)). Attach an email notification channel in Cloud Monitoring after creation.
* **View Logs:**
  ```bash
  gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="swasthya-web"' --project=geminisprint26del-4685 --limit=20
  ```
* **Teardown (`infra/teardown.sh`):**
  ```bash
  CONFIRM_TEARDOWN=YES bash infra/teardown.sh
  ```
