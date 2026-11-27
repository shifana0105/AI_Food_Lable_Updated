# NutriScan — AI Food Label Reader & Personalized Nutrition Assistant

Scan any packaged food's nutrition label and get an instant, deeply
personalized health assessment — not just a generic score, but one
that accounts for your specific health conditions (and their severity),
allergies, diet, age, and life stage. When a product isn't a good fit,
NutriScan finds real, better-rated alternatives from a live database
of branded products.

## What it does

- **Reads any label** via PaddleOCR + OpenCV — no barcode required,
  works from a photo of the nutrition facts panel and ingredient list.
- **Two scores, side by side**: a general Health Score (same for
  everyone, based on WHO/FDA-style nutrient thresholds) and a
  **personalized Match Score** built from your actual health profile.
- **Severity-aware personalization** — Diabetes, Blood Pressure, and
  High Cholesterol can be entered as real numbers (HbA1c, systolic/
  diastolic, total cholesterol) and classified against standard
  ADA/AHA/NCEP reference ranges, not just a yes/no checkbox. Kidney
  disease, heart disease, IBS, thyroid type, lactose intolerance, and
  pregnancy/breastfeeding food-safety checks are all supported.
- **Allergy-safe by design** — covers all 9 FDA major allergens
  (including sesame) and hard-flags a match rather than just noting it.
- **10 diet styles** — Vegetarian, Vegan, Jain, Eggetarian,
  Non-Vegetarian, Pescatarian, Halal, Kosher, Keto, Paleo — each with
  real ingredient-conflict detection.
- **Real brand comparison** — when a scan doesn't score well, find
  actual better-rated products in the same category via Open Food
  Facts (3M+ real products), not fabricated suggestions.
- **NutriBot** — an AI nutrition assistant (Gemini-backed) embedded
  directly under each scan result, scoped to that specific product and
  grounded in its real extracted data — not a general-purpose chatbot.
  Answers with your actual profile in mind, refuses off-topic
  questions, and never breaks character. Supports voice output
  everywhere (Expo's built-in text-to-speech) and voice input on web
  (the browser's native speech recognition).

## Architecture

```
React Native (Expo, web + mobile)
        │  HTTPS / JSON
        ▼
Node.js + Express Backend  (auth, scan history, Open Food Facts proxy)
        │
        ├──► MongoDB — users + scan history
        ├──► Open Food Facts API — real product comparison
        └──► FastAPI OCR Microservice (HTTP via Axios)
                    │
                    └──► PaddleOCR + OpenCV → nutrition parsing →
                         deterministic scoring engine + trained
                         Random Forest health-grade model
```

Three independently runnable services:

| Service | Path | Stack |
|---|---|---|
| Frontend | `frontend/` | React Native (Expo), react-native-web |
| Backend | `backend/` | Node.js, Express, MongoDB (Mongoose) |
| OCR service | `ocr-service/backend/` | Python, FastAPI, PaddleOCR, scikit-learn |

## Running it locally

Three terminals, in order:

```bash
# 1. OCR service
cd ocr-service/backend
python -m venv venv && venv\Scripts\activate   # or source venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000

# 2. Node backend
cd backend
npm install
npm run dev

# 3. Frontend
cd frontend
npm install
npm run dev
```

**Requirements**: the frontend runs on Expo SDK 57, which needs
**Node.js 22.13 or newer**. Run `node -v` to check — if you're on an
older Node version, the frontend won't install/run correctly until you
upgrade.

**On a physical phone (Expo Go)**: use `npm start` instead of `npm run
dev` (that command is web-only). Your Expo Go app version must match
this project's SDK — if you see "Project is incompatible with this
version of Expo Go," your phone's Expo Go app updated to a newer SDK
than the project uses; this project was last aligned to SDK 57.

Before your first real scan:
- Place your trained model at `ocr-service/backend/app/models/food_grade_model.pkl`
  (falls back to a rule-based scorer if absent — the app still works,
  just without the trained model).
- For the NutriBot chat assistant, add your own Gemini key to
  `GEMINI_API_KEY` in `backend/.env` (get one at
  https://aistudio.google.com/apikey) — everything else in the app
  works without it; chat just returns a clear "not configured" message
  until it's set.
- No API keys are required for scanning or comparison — PaddleOCR runs
  locally and Open Food Facts needs no key.
- **Running on a physical phone via Expo Go**: your phone and computer
  must be on the same Wi-Fi network. The app auto-detects your
  computer's LAN IP for API calls — no manual configuration needed.

See `backend/README.md` for backend-specific detail.

## Deploying to Vercel

Vercel is genuinely a good fit for two of these three services, and a
poor fit for the third — worth knowing before you deploy, not after:

| Service | Vercel? | Why |
|---|---|---|
| Frontend | ✅ Yes | Exports to a static site (`expo export --platform web`) — exactly what Vercel is built for. |
| Node backend | ✅ Yes | Refactored to run as a Vercel serverless function (`backend/api/index.js`) alongside the same code that runs it locally — nothing is duplicated. |
| OCR service | ❌ No | PaddleOCR is a heavy, stateful ML workload with real model-loading time and no fit for short-lived serverless functions. A real one-click deployment config is included for Render instead (`render.yaml` + `ocr-service/backend/Dockerfile`) — see below. |

**Deploy the frontend** (as its own Vercel project, root directory `frontend/`):
1. Import the repo into Vercel, set the project root to `frontend/`.
2. Vercel will use `frontend/vercel.json` automatically (build command `npm run build`, output `dist/`).
3. Set one environment variable: `EXPO_PUBLIC_API_BASE_URL` → your deployed backend's URL + `/api/v1` (e.g. `https://your-backend.vercel.app/api/v1`).

**Deploy the backend** (as a separate Vercel project, root directory `backend/`):
1. Import the repo again as a second project, root set to `backend/`.
2. Vercel will use `backend/vercel.json` automatically.
3. Set environment variables (see `backend/.env.example`): `MONGODB_URI` (a hosted MongoDB — Atlas's free tier works well, since Vercel has no persistent disk for a local database), `JWT_SECRET` (a real random value — **required**, the app refuses to boot without one when `NODE_ENV=production`, which Vercel sets automatically), `CORS_ORIGIN` (your frontend's Vercel URL), `GEMINI_API_KEY`, `OCR_SERVICE_URL` (wherever you deployed the OCR service — see below), and the `OFF_*` variables if you want to override their defaults.

**Deploy the OCR service to Render** (a real Blueprint is included — `render.yaml` at the repo root):
1. Push this repo to GitHub/GitLab.
2. In Render: **New → Blueprint**, point it at the repo. Render finds `render.yaml` automatically and builds `ocr-service/backend/Dockerfile` — a real container definition (not a generic buildpack guess), since PaddleOCR/OpenCV need specific system libraries (`libgomp1` for PaddlePaddle's CPU inference, plus a few shared image-codec libraries) that a plain Python buildpack won't reliably include.
3. Once it's live, copy the service URL Render gives you and set it as `OCR_SERVICE_URL` in the Node backend's Vercel environment variables.
4. Prefer Railway or Fly.io instead? The same `Dockerfile` works there too — just point either platform at `ocr-service/backend/` directly, no separate config needed.

**Honest limits on what I could verify for the OCR service specifically**: I don't have Docker available to actually run this build end-to-end, so I verified what's checkable without it — confirmed no GUI OpenCV functions are used (safe to run headless), and ran a real dependency-resolution check (not a full install) confirming every package in `requirements.txt` resolves without version conflicts. The actual container build itself is untested from my side; that's the one piece a real deployment run will confirm.

**One real limitation to know about**: on Vercel, scan images are written to `/tmp` (see `backend/src/middleware/upload.js`) rather than a persistent local folder, since Vercel's filesystem is read-only outside `/tmp` and `/tmp` itself doesn't survive between separate invocations. This means scan history thumbnails work within a session but aren't reliably durable on Vercel long-term — a real production deployment should point image storage at S3, Cloudinary, or similar object storage instead. This wasn't built out here since it needs real cloud credentials to implement and test properly; the upload path is already abstracted (`UPLOADS_DIR`) so swapping it for a cloud SDK call is a contained change when you're ready for it.

## Known production-readiness notes

This project was built and hardened for a functional, feature-complete
review — a few things are worth knowing before a real deployment:

- **Secrets**: `JWT_SECRET` must be set via environment variable in
  production — the app refuses to boot with the default dev secret
  when `NODE_ENV=production` (see `backend/src/config/env.js`).
- **CORS**: defaults to `*` for easy local development; set
  `CORS_ORIGIN` to your actual frontend domain(s) before deploying.
- **Uploaded images** are stored on local disk (`backend/src/uploads/`)
  so scan history can show thumbnails later. This works for local
  development and single-instance deployments, but won't survive a
  redeploy on platforms with ephemeral filesystems (Heroku, most
  containers) and won't scale across multiple instances — migrating to
  object storage (S3, Cloudinary, etc.) is the recommended next step
  for a multi-instance production deployment.
- **Rate limiting** is in place on auth, scan, and comparison
  endpoints (`backend/src/middleware/rateLimiter.js`) to protect
  against brute-force login attempts and abuse of the OCR pipeline
  and the shared Open Food Facts API.
