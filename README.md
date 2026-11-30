# Zubaan — Turning Spoken Job Deals into Confirmed Terms

**Zubaan** is a bilingual (Hindi & English) voice-first web application that helps domestic workers and household employers independently articulate expectations, surface unspoken or conflicting terms neutrally, and create a shared summary of **only the terms that both people explicitly confirm**.

> **Important Notice:** *"This is a record of what both people confirmed. It is not a legal contract or legal advice."*  
> *"यह दोनों व्यक्तियों द्वारा पुष्टि की गई शर्तों का रिकॉर्ड है। यह कोई कानूनी अनुबंध या कानूनी सलाह नहीं है।"*

- **Pitch Deck:** [docs/zubaan-pitch-deck.pdf](docs/zubaan-pitch-deck.pdf)

---

## Core Design & Safety Principles

1. **Private Independent Collection:** Each party enters expectations privately using a 6-digit agreement code and a 256-bit URL-safe role token (`SHA-256` hashed server-side). Neither participant sees the other's answers while collecting (`disclosure_allowed` stays `false` until both complete or end collection).
2. **Silence Is Never Consent:** Every term requires explicit verbal or button confirmation after read-back. Hesitation, unclear responses, skipping, or ending early never finalize a term silently. **`"Not Agreed"` is always a valid outcome.**
3. **Neutral Deterministic Comparison:** Server-side normalization (`backend/normalizer.py` — e.g., `1 month = 30 days`) and state machine rules (`backend/state_machine.py`) classify each term with deterministic precedence **`Missing > Vague > Match / Mismatch`** without favoring either role.
4. **7 Core Terms + Optional Extra Terms:** Covers **Monthly Salary**, **Daily Working Hours**, **Weekly Off**, **Paid Leave**, **Duties**, **Advance & Repayment**, and **Notice Period**, plus optional custom terms proposed by either side and accepted or rejected explicitly on versioned proposals (`v1 -> v2`).
5. **Voice-First + Always-Available Fallbacks:** Works in spoken Hindi, English, or Hinglish via browser audio recording + Gemini transcription, browser Web Speech API fallback, or direct typed input — plus offline-ready read-back via `speechSynthesis` (`hi-IN` / `en-IN`, digit-by-digit after two rejections) and interactive **Demo Mode**.
6. **Exit Safety & Short Retention:** Single consolidated bilingual consent + readiness check (*"Are you able to speak freely right now?"*), Pause / Resume (via safe header logo navigation or saved role link), **Stop & Delete**, and 7-day automatic agreement purge.

---

## Architecture & Technology Stack

| Layer | Technologies & Modules |
| :--- | :--- |
| **Frontend** | React 18, TypeScript, Vite 6, Lucide icons, bundled `@fontsource` fonts (`EB Garamond`, `Noto Serif Devanagari`, `Plus Jakarta Sans`, `Noto Sans Devanagari`, `Noto Sans`) |
| **Browser Voice & Audio** | `MediaDevices.getUserMedia`, `MediaRecorder`, Web Audio `AnalyserNode` (`256`-sample RMS/FFT bars), `speechSynthesis` (`hi-IN` / `en-IN`), Web Speech API (`SpeechRecognition`) fallback |
| **Backend API** | Python 3.12, FastAPI, Pydantic v2, `uvicorn`, `httpx` |
| **Persistence & Security** | SQLite WAL (`./data/zubaan.db`) with JSON state, 7-day lazy + hourly purge, per-IP rate limiting (`JoinRateLimiter`), `hmac.compare_digest` hashed role bearer tokens |
| **AI & Fallbacks (`google-genai`)** | `gemini-3.5-transcribe` (`POST /api/transcribe`, `v1beta` Interactions API, `store=False`) and `gemini-3.5-flash-lite` (`POST /api/extract` & `POST /api/interpret-confirmation`, `thinking_level="minimal"`, `store=False`), each paired with a zero-key deterministic Python EN/HI/Hinglish parser and classifier fallback (`8.0s` timeout) |

---

## Project Structure

```text
zubaan/
├── backend/
│   ├── ai_extractor.py      # Gemini flash-lite extractor & confirmation interpreter + deterministic conflict checks
│   ├── clock.py             # Clock abstraction for deterministic TTL testing
│   ├── config.py            # Pydantic Settings loaded from environment / optional .env
│   ├── database.py          # SQLite WAL persistence & 7-day TTL purge
│   ├── demo.py              # Demo agreement seed data (salary match + Sunday/Monday mismatch scenario)
│   ├── main.py              # FastAPI app factory, lifespan purge task & static SPA serving
│   ├── models.py            # Typed schemas for 7 core terms, extra terms & API contracts
│   ├── normalizer.py        # Canonical unit normalization & bilingual summary formatting
│   ├── parser.py            # Zero-key deterministic Hindi/English/Hinglish term & confirmation parser
│   ├── prompts.py           # Exact bilingual prompts, disclaimers & term question copy
│   ├── routes.py            # REST endpoints under /api/*
│   ├── security.py          # 6-digit codes, SHA-256 role tokens, HMAC lookup & IP join rate limiter
│   ├── state_machine.py     # Authoritative bilateral comparison & versioned confirmation rules
│   └── transcriber.py       # Stateless audio transcription via gemini-3.5-transcribe (4.5MB limit, 8s timeout)
├── docs/
│   └── zubaan-pitch-deck.pdf # 8-slide prototype pitch deck with verifiable citations & fallback analysis
├── frontend/
│   └── src/                 # Bilingual React workspace, Web Audio capture, Consent, Ledger & Shared Record
├── tests/                   # Backend pytest test suite (parser, normalizer, state machine, security, fallback, E2E)
├── Dockerfile               # Multi-stage Node 22 + Python 3.12 non-root container build
├── docker-compose.yml       # Single-container local/host deployment with /data persistent volume
├── requirements.txt
└── .env.example
```

---

## Environment Configuration

Zubaan works out of the box **without any API key** using its deterministic bilingual parser and browser/typed input modes. Add a Gemini API key to `.env` (git-ignored) to enable `gemini-3.5-transcribe` audio transcription and `gemini-3.5-flash-lite` Hinglish extraction and confirmation interpretation:

```env
GEMINI_API_KEY=
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_TRANSCRIBE_MODEL=gemini-3.5-transcribe
ZUBAAN_DB_PATH=./data/zubaan.db
ZUBAAN_TTL_DAYS=7
ZUBAAN_JOIN_RATE_LIMIT_PER_MINUTE=5
```

Never commit `.env` files or API credentials to version control.

---

## Running Locally

### Backend & Static Production Build

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

cd frontend
npm install
npm run build
cd ..

cp .env.example .env   # Optional: add your GEMINI_API_KEY
uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000) in your browser. For frontend hot-reload during development, run `npm run dev` inside `frontend/` (with Vite proxying `/api` requests to port `8000`).

### Vercel Serverless Deployment

Zubaan includes minimal Vercel configuration (`vercel.json` and `api/index.py`) so the Vite SPA (`frontend/dist`) deploys cleanly to Vercel CDN while `/api/*` requests execute via Python FastAPI serverless functions:

- **Environment Variables:** Configure `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-3.5-flash-lite`, and `GEMINI_TRANSCRIBE_MODEL=gemini-3.5-transcribe` inside Vercel Project Settings.
- **Persistence Modes:**
  - If `KV_REST_API_URL` & `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN`) are configured, Zubaan persists bilateral agreements across serverless invocations in shared Redis REST storage (`storage_mode: redis_rest_persistent`).
  - Without external KV credentials, Vercel serverless falls back safely to `/tmp/zubaan.db` (`storage_mode: vercel_tmp_ephemeral`) rather than failing on the read-only code filesystem; note that ephemeral `/tmp` state is scoped to warm serverless instances and does not persist across cold starts or independent instances.

### Docker & Docker Compose

```bash
docker compose up --build -d
curl -s http://localhost:8000/api/health
```

The container exposes port `8000`, persists SQLite state on the `zubaan_data` volume at `/data/zubaan.db`, and includes a built-in container healthcheck against `GET /api/health`.

---

## Verification & Automated Tests

Run all automated suites from the repository root:

```bash
# Backend test suite
source .venv/bin/activate
pytest -v

# Frontend unit/component tests & production TypeScript/Vite build
cd frontend
npm test
npm run build
```

---

## Key API Endpoints

| Method & Path | Purpose |
| :--- | :--- |
| `GET /api/health` | Service status, active AI/transcription mode disclosure, and agreement count |
| `GET /api/capabilities` | Configured AI availability, retention days, languages (`en`, `hi`), and official disclaimers |
| `GET /api/questions` | Bilingual structured prompts for all 7 core terms |
| `POST /api/transcribe` | Stateless microphone audio transcription via `gemini-3.5-transcribe` |
| `POST /api/extract` | Candidate term extraction (`gemini-3.5-flash-lite` or deterministic parser fallback + conflict detection) |
| `POST /api/interpret-confirmation` | Spoken confirmation intent classifier (`affirm`, `reject`, `correction`, `unclear`) |
| `POST /api/agreements` / `POST /api/agreements/join` | Create or join an agreement session (`6`-digit code + bearer role token) |
| `POST /api/agreements/{code}/freedom-check` | Record initial readiness check and exit control |
| `PUT /api/agreements/{code}/language` | Switch session language (`en` / `hi`) |
| `GET /api/agreements/{code}/state` | Role-scoped bilateral state (withholds counterparty answers until mutual completion) |
| `POST /api/agreements/{code}/terms` | Submit a collected term (`7` core keys) |
| `POST /api/agreements/{code}/complete-collection` | Mark caller's collection finished and compute comparison when both complete |
| `POST /api/agreements/{code}/additional-terms` | Propose/remove/decide/correct optional extra terms |
| `POST /api/agreements/{code}/terms/{term_key}/clarify` | Submit neutral clarification proposal on mismatched/vague terms |
| `POST /api/agreements/{code}/terms/{term_key}/decision` | Explicit confirm / reject / mark `"Not Agreed"` on current term version |
| `POST /api/agreements/{code}/end-early` / `DELETE /api/agreements/{code}` | End session safely or delete agreement immediately |
| `POST /api/demo/start` | Launch pre-populated interactive Demo Mode scenario |

---

## Honest Privacy & Scope Limitations

- **No Raw Audio or Transcript Storage in Zubaan:** Recorded audio buffers stay in server RAM during the request and are not saved to SQLite; raw spoken transcripts are not stored as term state. When `GEMINI_API_KEY` is configured, audio/text payloads traverse Google Gemini endpoints (`store=False`; Google AI Studio Free Tier vs Paid Tier terms govern Google-side data handling).
- **No Detection of Off-Screen Pressure:** No web app can verify whether someone is alone or unpressured outside the screen. Pause/Resume, Stop & Delete, and neutral `"Not Agreed"` states reduce friction without claiming physical safety enforcement.
- **Not a Legal Instrument:** Confirmed records help households and workers verify shared expectations clearly in Hindi or English; they do not constitute legal advice or a legally enforceable contract.
