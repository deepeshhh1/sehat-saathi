# Sehat Saathi

Sehat Saathi is a patient pre-consultation app the MEDICODERS team built for the state-level hackathon. It turns a patient's history into a short summary for the doctor.

**Live demo:** https://sehat-saathi-brown.vercel.app

All patient records in this project are synthetic demo data. This is a hackathon demo, not a production healthcare system. It does not connect to any hospital, ABDM, or payment provider, and AI drafts always require doctor review — the app does not diagnose or prescribe.

## What it does

- **Patient pre-consultation (Sehat Sankalan):** the patient answers adaptive questions about their concern, symptoms, medicines and history before the visit, then reviews and confirms the summary. Drafts stay private from the doctor until confirmed.
- **Clinical Story for the doctor:** a short, source-linked summary of the confirmed concern, relevant history, reports and medicines, so the consultation starts from the patient's story instead of a blank page.
- **Medication reconciliation:** medicines the patient reports are matched against records; uncertain medicine identity stays marked unresolved instead of being guessed.
- **Consultation and prescription:** the doctor records findings, reviews the summary, writes the assessment and orders, and explicitly attests to seal the consultation and prescription. The completed record appears in the patient timeline.
- **AASPAS arrival check-in:** the patient's physical arrival at the clinic is verified before the Clinical Story unlocks (see "AASPAS check-in" below).
- **AASPAS Pay (simulation):** after a reviewed consultation the doctor can request payment; the patient phone companion shows the itemized bill to accept or reject. Confirming records a simulation only — no UPI or money movement.
- **Health Pulse:** seeded demo vitals/activity data, clearly labelled synthetic.

## Tech stack

- **Backend:** Python, FastAPI, SQLAlchemy, SQLite, PyJWT (bcrypt password hashing)
- **Frontend:** plain HTML/CSS/JavaScript (no build step), served by a small Python static server that proxies `/api`
- **AASPAS:** Python ultrasonic beacon (19.2 kHz), phone listener (FFT detection), LAN presence proxy, HMAC-SHA256 challenge–response
- **AI drafts:** local deterministic provider by default (no key needed); optional Gemini via the `google-genai` SDK when configured
- **Deployment:** Vercel (static frontend + Python serverless API)

## Project structure

```
sehat-saathi/
├── backend/            FastAPI backend
│   ├── app/            API code (routers, models, auth, AI draft providers)
│   ├── seed.py         Creates the synthetic demo data
│   └── requirements.txt
├── frontend/           Web UI (index.html, phone.html, assets/js, assets/css)
├── aaspas/             Ultrasonic beacon, phone listener, presence proxy
├── phone/              Termux phone-listener setup (scripts + guide)
├── runtime/            Local demo supervisor (run_demo.py) + web server
├── api/                Vercel serverless entry point
├── tools/              Arrival simulation, phone-bundle builder, QA runner
├── tests/              Backend and browser test suites
├── docs/               Design and delivery notes
├── START_DEMO.bat      Windows one-click start (also .ps1 scripts)
└── QUICK_START.md      Short run guide (Hinglish)
```

## Run on a computer

You need Python 3.12+ and internet for the first dependency install.

### Windows (easiest)

1. Clone the repo and open the folder.
2. Double-click **START_DEMO.bat**. First run sets up the environment automatically.
3. The browser opens at **http://127.0.0.1:5500/#/login**.
4. Double-click **STOP_DEMO.bat** to stop. **RESET_DEMO.bat** resets the demo data.

### Linux / macOS (manual)

```sh
git clone https://github.com/deepeshhh1/sehat-saathi.git
cd sehat-saathi
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt
export SEHAT_SAATHI_SECRET_KEY="change-me-to-a-long-random-string"
python backend/seed.py
```

Then start the backend and the web server in two terminals:

```sh
# Terminal 1 — API on port 8000
cd backend && uvicorn app.main:app --host 127.0.0.1 --port 8000

# Terminal 2 — web UI on port 5500 (from the repo root)
python runtime/web_server.py --port 5500 --backend-port 8000
```

Open **http://127.0.0.1:5500/#/login**.

To also run the AASPAS presence proxy (port 9876) for the physical check-in flow:

```sh
pip install -r requirements-aaspas.txt
python -m aaspas.proxy_server
```

### Demo logins

The seed creates synthetic demo accounts (local/demo use only). All use the password `SehatSaathi2026!`:

| Role | Email |
|---|---|
| Doctor | `doctor@sehatsaathi.demo` |
| Patient | `ramesh@sehatsaathi.demo` |
| Caregiver | `caregiver@sehatsaathi.demo` |

The demo patient is "Deepesh Chauhan", UHID `10482`, OPD token `GM-18` (synthetic). The identity-confirmation step in the doctor flow asks for this UHID.

### Optional: Gemini AI drafts

By default AI drafts are generated locally with deterministic rules — no key needed. To use Gemini instead, set `AI_PROVIDER=gemini` and your own `GEMINI_API_KEY` in `backend/.env` (see `backend/.env.example`), then restart the backend. Never put real keys in the frontend or commit them.

## Run on a phone with Termux

There are two ways to use a phone. Pick the one you need.

### Option A — Run the whole app on the phone

This runs Sehat Saathi entirely on your Android phone and opens it in the phone browser. Good for testing without a computer.

1. Install **Termux** (from F-Droid or the Play Store) and open it.
2. Update packages and install Python and Git:

   ```sh
   pkg update && pkg upgrade
   pkg install python git
   ```

3. Clone the project:

   ```sh
   git clone https://github.com/deepeshhh1/sehat-saathi.git
   cd sehat-saathi
   ```

4. Install dependencies (this takes a few minutes the first time):

   ```sh
   pip install -r backend/requirements.txt
   ```

   If `pip` complains about a package building from source, install the build tools and retry:

   ```sh
   pkg install clang rust binutils
   pip install -r backend/requirements.txt
   ```

5. Set a secret key and create the demo data:

   ```sh
   export SEHAT_SAATHI_SECRET_KEY="change-me-to-a-long-random-string"
   export SEHAT_SAATHI_DEMO_MODE=true
   python backend/seed.py
   ```

6. Start the backend (leave this running):

   ```sh
   cd backend
   uvicorn app.main:app --host 127.0.0.1 --port 8000
   ```

7. Open a **new Termux session** (swipe from the left edge → New session), go back to the project folder, and start the web server:

   ```sh
   cd ~/sehat-saathi
   python runtime/web_server.py --port 5500 --backend-port 8000
   ```

8. Open your phone browser and go to **http://localhost:5500/#/login**. Sign in with a demo login from the table above.

**Check-in on the phone:** because `SEHAT_SAATHI_DEMO_MODE=true` is set, the doctor view shows a **"Demo check-in (simulated)"** button. Tap it to complete the arrival step without any beacon hardware, then confirm the patient identity with UHID `10482`. The arrival is recorded and shown as simulated.

**Stop / restart:** press `Ctrl+C` in each Termux session to stop a server. To restart later, repeat steps 6–8 (you do not need to reinstall or re-seed). If Termux is closed, the servers stop; start them again the same way.

### Option B — Phone as the AASPAS listener (clinic setup)

This is the physical check-in setup: the app runs on a clinic laptop, and the patient's phone listens for the clinic's ultrasonic beacon.

1. Run the app on the laptop (Windows: **START_DEMO.bat**). Note the laptop's Wi-Fi IP shown by the launcher.
2. On the phone, install **Termux**, **Termux:Boot** and **Termux:API** (all from the same source, e.g. F-Droid). Open Termux:Boot once and allow notifications for Termux:API.
3. Download `aaspas-phone.zip` from the app's readiness page (`http://<LAPTOP_IP>:5500/runtime.html`) to the phone.
4. In Termux:

   ```sh
   pkg install unzip
   termux-setup-storage
   mkdir -p ~/sehat_sutra
   unzip ~/storage/downloads/aaspas-phone.zip -d ~/sehat_sutra
   cd ~/sehat_sutra
   bash setup_phone.sh <LAPTOP_WIFI_IP>
   python patient_listener.py --no-diag
   ```

   Replace `<LAPTOP_WIFI_IP>` with the laptop address from step 1. Grant microphone permission when asked. If the setup reports no PortAudio input device, it stops on purpose — a package install cannot prove the microphone works at 19.2 kHz.
5. With the listener running, start the clinic beacon on the laptop (`START_DEMO_BEACON.bat`, or `.\start_demo.ps1 -EnableBeacon`). When the phone hears the 19.2 kHz tone near the clinic speaker, it completes the signed check-in automatically and the doctor's screen shows the verified arrival. No button press is needed on the phone.
6. After a successful foreground test, you can reboot the phone and let Termux:Boot restart the listener in the background. Check `~/aaspas_listener.log` if detection does not happen, and review battery/autostart restrictions for Termux on your device.

Full details: [phone/README.md](phone/README.md).

## AASPAS check-in — how it works

AASPAS is the arrival-verification layer integrated into Sehat Saathi. Physical presence is the trigger; identity is proven cryptographically:

1. The doctor starts an OPD presence session in the app. The clinic speaker emits a 19.2 kHz ultrasonic beacon.
2. The patient's phone listener detects the tone (FFT), then asks the LAN presence proxy for a fresh challenge. The backend issues a single-use nonce bound to the patient and visit (60-second expiry).
3. The phone signs the challenge with HMAC-SHA256 using the patient's presence secret and submits the proof. The proxy relays it to the backend with the doctor's session.
4. The backend verifies the HMAC, consumes the nonce (replay protection), and records a verified arrival (120-second TTL).
5. The doctor then confirms the patient's identity in person (UHID match). Only then does the Clinical Story unlock.

Proximity alone is never treated as identity: detection, cryptographic verification and identity confirmation are separate stages, and the UI shows each stage's state.

### Demo check-in (website / no hardware)

On the public website there is no clinic speaker and no phone listener, so the physical step cannot happen. For demo deployments, set `SEHAT_SAATHI_DEMO_MODE=true`:

- The doctor's arrival screen shows a clearly labelled **"Demo check-in (simulated)"** button.
- Clicking it runs the same server-side challenge + HMAC verification, so the arrival gate, nonce single-use and TTL behave exactly as in the physical flow.
- The stored verification is marked `DEMO_SIMULATION`; every status response reports `is_simulated: true`, and the UI shows "Simulated check-in — no phone, beacon or SMS used" instead of claiming an acoustic arrival.
- The identity-confirmation step (UHID) still has to be completed by the doctor, exactly as in the real flow.
- With demo mode off, the endpoint returns 403 and no simulated arrival is possible.

There is also a command-line equivalent for local testing: `python tools/simulate_arrival.py` (needs the proxy running).

## Tests

```sh
python tools/test_all.py     # backend suites, fresh SQLite per suite
npm install
npm run test:browser         # browser workflow tests (needs Chrome)
```

Tests use isolated databases, mocked AI and synthetic data. They never play audio or make live AI calls.

## Deployment

The live demo runs on Vercel: the static frontend is served from `frontend/` (see rewrites in `vercel.json`) and `api/index.py` exposes the FastAPI app as a serverless function. Set `SEHAT_SAATHI_DATABASE_URL` to shared PostgreSQL for durable demo state across Vercel instances. See [hosted database setup](backend/README.md#hosted-demo-database). `SEHAT_SAATHI_SECRET_KEY` must be set in the Vercel project environment.

## Notes and limits

- Synthetic demo data only; seeded records are marked as demo in the UI.
- The local AI draft provider is deterministic and offline; cloud OCR/STT are not connected.
- AASPAS Pay is a simulation; it never contacts a payment provider.
- The phone microphone response at 19.2 kHz, speaker output and locked-screen listener survival need physical device testing per phone model.
- This project is a hackathon demo. It is not production healthcare security and must not be used with real patient data.

## Browser session regression tests

The browser now saves a sign-in only after the profile request succeeds.
Logging out cancels a pending login. A response from a previous account
cannot supply data to the active account or sign it out with a delayed 401.

Run `node --test tests/api_session.test.js` with Node 18 or newer.
The tests supply synthetic responses, including delayed replies, missing
JSON and empty responses. They exercise the browser API client in isolation.
The multi-portal workflow and deployed backend require separate checks.
