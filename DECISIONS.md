# Architectural & Engineering Decisions (`DECISIONS.md`)

## 1. Build Type: Single Node.js Web App + REST API (No ADK / No LLM)
* **Choice:** Single containerized Node.js 22 + Express web application serving both the responsive green-and-white UI and the REST API.
* **Trade-off:** Avoids separate frontend hosting / CORS overhead, eliminates LLM latency and token cost, and guarantees deterministic enforcement for patient consent, RBAC, hash-chained audit logs, and email state machines.

## 2. Region: `asia-south1` (Mumbai)
* **Choice:** Co-locate Cloud Run, Firestore Native, Cloud Storage, Artifact Registry, and Cloud Scheduler in `asia-south1`.
* **Trade-off:** Minimizes latency for users in India and satisfies regional data residency within GCP's free-tier eligible regions.

## 3. Unified Auth in Node.js + Firestore (vs. Firebase Auth)
* **Choice:** Store user credentials (Argon2/scrypt password hashes), mailbox verification state, `/claim` activation tokens, and per-device login alerts in the single Firestore database and Node.js auth layer.
* **Trade-off:** Satisfies the strict "no second auth system, no parallel database" requirement and keeps all auth state inside `asia-south1` (Firebase Auth is global/non-regional).

## 4. Least-Privilege Service Accounts (vs. Default Compute SA)
* **Choice:** Dedicated `swasthya-run-sa` (project-level `roles/datastore.user`, `roles/logging.logWriter`, `roles/monitoring.metricWriter`; bucket-scoped `roles/storage.objectAdmin`; secret-scoped `roles/secretmanager.secretAccessor`) and `swasthya-cron-sa` (`roles/run.invoker` added at deploy time).
* **Trade-off:** Slightly more setup in `infra/setup.sh`, much smaller blast radius.
* **Lab Override Note (`geminisprint26del-4685`):** Because `devstar4685@gcplab.me` lacks `resourcemanager.projects.setIamPolicy` in the `gcplab.me` sandbox, `swasthya-run-sa` could not be granted project-level `roles/datastore.user`. With explicit user authorization, the live lab deployment runs as `638765275515-compute@developer.gserviceaccount.com` with explicit bucket and secret bindings.

## 5. Cost Guardrails ($5/month hard cap, $0 target)
* **Choice:** Cloud Run `min-instances=0`, Firestore Native free tier, GCS Standard with private access, Artifact Registry cleanup policy (`keepCount=3`, delete untagged `>1d`), and Billing Budget alerts at 50%, 90%, and 100% of `$5.00`.
* **Trade-off:** Cold starts of ~1–2s after idle periods in exchange for $0 idle compute cost.

## 6. Dual-Mode Storage & Database Adapters (`Local` vs. `Firestore + GCS`)
* **Choice:** Abstract database (`src/db/`) and blob storage (`src/storage/`) behind identical interfaces supporting `DB_MODE=local`/`BLOB_MODE=local` for zero-cost local dev & testing and `DB_MODE=firestore`/`BLOB_MODE=gcs` for Cloud Run production.
* **Trade-off:** Local file-locked JSON store keeps local development and CI tests deterministic without emulators or paid services, while Firestore transactions enforce atomic audit-chain sequencing in production.

## 7. Email Outbox State Machine + Optional Free-Tier SMTP
* **Choice:** Persistent `email_jobs` collection tracking `queued`, `sent`, `failed`, `delivered`, and `bounced` states with exponential backoff retries, per-device login alert dedupe, template toggles, safe token-redacted previews, and strict mailbox-verification gating before sending Health Card PDFs.
* **Trade-off:** Works immediately at $0 without external paid email APIs, while supporting real delivery whenever `SMTP_HOST`/`SMTP_USER`/`SMTP_PASS` are configured.
