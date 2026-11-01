# Deploy: how to put the app live again

Backend on Google Cloud Run, frontend on Vercel, sign-in by Clerk (development keys). All free tiers.
Replace the `YOUR_...` placeholders with your own values; nothing here is secret.

## How it fits together

| Part | Where | What is deployed | Files |
|---|---|---|---|
| Backend (FastAPI) | Google Cloud Run, service `backend-digger-api` | `backend/` built into a container | `Dockerfile`, `.gcloudignore`, `scripts/deploy-backend.sh` |
| Frontend (Vite React) | Vercel, project `backend-digger` | `frontend/` built to static files | `vercel.json`, `.vercelignore`, `scripts/deploy-frontend.sh` |
| Sign-in | Clerk | nothing deployed; keys only | `backend/.env`, `frontend/.env.local` |

Users open the **frontend** address. The browser then calls the backend address.

## One-time setup (skip if already done)

1. Google Cloud: create an account with billing at https://console.cloud.google.com (2-step verification must be on).
2. Vercel: sign up at https://vercel.com/signup with GitHub.
3. Install the tools and log in (a terminal, not Claude, because of passwords):

```bash
brew install --cask google-cloud-sdk
npm i -g vercel
gcloud auth login
vercel login
```

4. Point gcloud at your project and enable the services:

```bash
gcloud config set project YOUR_PROJECT_ID
gcloud config set run/region europe-west1
gcloud services enable run.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com
```

5. A new Google project may refuse the first build (error: `storage.objects.get` denied). Give the build account its role once:

```bash
gcloud projects add-iam-policy-binding YOUR_PROJECT_ID \
  --member="serviceAccount:YOUR_PROJECT_NUMBER-compute@developer.gserviceaccount.com" \
  --role="roles/cloudbuild.builds.builder" --condition=None --quiet
```

The project number is in `gcloud projects describe YOUR_PROJECT_ID`.

## Deploy the backend (about 5 to 8 minutes)

```bash
bash scripts/deploy-backend.sh
```

It reads `backend/.env` on your machine and passes the non-empty values to Cloud Run. It ends with `Service URL: https://...run.app`. Check it:

```bash
curl YOUR_BACKEND_URL/health        # {"status":"ok"}
```

## Deploy the frontend (about 3 to 5 minutes)

```bash
bash scripts/deploy-frontend.sh YOUR_BACKEND_URL
```

It sets the public `VITE_*` settings on Vercel (the Clerk publishable key comes from `frontend/.env.local`, never the secret key) and deploys to production. It must run from the repo root because the build also reads `mocks/` and `docs/`.

## Let the frontend call the backend (first deploy, or when the frontend address changes)

The backend only answers browsers it knows. Set the frontend addresses, comma-separated:

```bash
gcloud run services update backend-digger-api \
  --update-env-vars "^@^CORS_ORIGINS=https://YOUR-FRONTEND.vercel.app"
```

To keep it on every later redeploy, put the same address in `backend/.env` as `CORS_ORIGINS_LIVE=https://YOUR-FRONTEND.vercel.app`. `deploy-backend.sh` sends it to Cloud Run as `CORS_ORIGINS`. The plain `CORS_ORIGINS` line in `.env` stays for local use and is never deployed.

## Redeploy after a code change

- Backend code changed: `bash scripts/deploy-backend.sh`
- Frontend code changed: `bash scripts/deploy-frontend.sh YOUR_BACKEND_URL`
- Only one side changed: deploy only that side.

## Good to know

- **Data is not deployed.** The live backend starts with an empty `/data` folder and loses it on a restart. Upload documents again in the developer console after each deploy.
- **"Development mode" label on the sign-in page** comes from Clerk's development keys. Only production keys with your own domain remove it.
- **Keys live in** `backend/.env` and `frontend/.env.local` (both git-ignored) and in the Cloud Run and Vercel settings. Never commit them.
- **Cost:** free tiers. Google's trial credit ends on its date; nothing is charged unless you click Upgrade. To stop all paid services: Google Cloud console, Billing, Account management, three dots on the project, Disable billing.

## Errors seen before

| Message | Cause | Fix |
|---|---|---|
| Cloud Build: `storage.objects.get` denied | new project, build account lacks a role | step 5 of the setup |
| Vercel: `Cannot find module '../../../mocks/...'` | deployed from `frontend/` only | deploy from the repo root (the script does) |
| Vercel: `Cannot find module '../data/...'` | `.vercelignore` rule `data/` matched every folder named data | keep rules anchored with a leading `/` |
| Browser CORS error on the live site | `CORS_ORIGINS` missing the frontend address | the CORS step above |
