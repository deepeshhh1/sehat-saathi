# SEHAT SUTRA — chalane ka simple tareeka

## Roz chalana

1. Is folder mein **START_DEMO.bat** double-click karo.
2. Browser khulega: **http://127.0.0.1:5500/#/login**.
3. Patient / Doctor / Caregiver choose karo. Demo accounts automatically sign in.
4. Band karna ho to **STOP_DEMO.bat** double-click karo.

**Normal startup silent hai. Speaker frequency aur browser chime emit nahi honge.** Alag backend, frontend aur proxy terminals ki zarurat nahi. Same launcher fresh running stack reuse karta hai.

PowerShell alternative:

```powershell
cd C:\Users\rahul\Desktop\Deepesh
.\start_demo.ps1
.\stop_demo.ps1
```

Script policy block ho to BAT use karo; system policy change ki zarurat nahi.

## Patient aur doctor flow

Patient ke Meri Sehat se Sehat Sankalan kholo, answers do, summary review karke checkbox aur Confirm use karo. Other tumhara actual written answer leta hai. Backend fail ho to draft rahega; retry kar sakte ho. Start a new draft current intake replace karta hai.

Doctor ko pehle arrival pending dikhega. **Silent mode mein bina physical signal ke arrival unlock nahi hogi.** Real verification ke baad Clinical Story khulti hai. Start consultation, recording preference, doctor notes, confirmed summary, manual assessment/orders aur final attestation complete karo. Finalized record patient timeline mein dikhega.

Automated tests software cryptographic fixtures se isolated test records unlock karte hain. Yeh real physical arrival ka evidence nahi hai.

## Phone par patient UI

Same Wi-Fi use karo. Launcher ya http://127.0.0.1:5500/runtime.html mein laptop Wi-Fi URL phone browser mein kholo. UI port 5500 aur listener proxy port 9876 chahiye. Backend 8000 laptop loopback par hai.

Connection fail ho to current Wi-Fi IP, private-network firewall permissions aur router client isolation check karo. Firewall poora disable mat karo. Phone voice capture trusted HTTPS secure context maang sakta hai; LAN HTTP par typed answers use karo.

## Phone listener — one-time setup

Readiness page se aaspas-phone.zip download karo. [phone/README.md](phone/README.md) mein exact Termux + Termux:Boot steps hain. Bundle mein laptop database/password/JWT nahi hain.

Setup real microphone input check karta hai. PortAudio input na mile to clearly rukega. Pehle se working audio setup preserve karo; package install microphone ka proof nahi hai. Foreground detection verify hone ke baad reboot, Termux closed aur locked-screen test complete karo. Is computer se phone physical tests execute nahi hue.

## Physical AASPAS test — sound only when you choose

Speaker ab opt-in hai. Sirf real acoustic test ke time:

```powershell
.\stop_demo.ps1
.\start_demo.ps1 -EnableBeacon
```

Already running silent stack ka mode change karne ke liye pehle stop zaroor karo. Wapas silent rehne ke liye stop karke normal START_DEMO.bat chalao. Current work aur software tests audio emit nahi karte.

Speaker ACTIVE sirf audio stream ka status hai. Arrival Verified fresh signed challenge backend accept karne ke baad aata hai. Detection, authentication aur chart activation alag stages hain.

## Naye laptop par setup

Python 3.12+ install karo, START_DEMO.bat chalao. Missing environment par launcher setup karta hai. First dependency installation ke liye internet chahiye. Root .env generated JWT secret/ports rakhta hai; backend/.env optional AI config rakhta hai. Existing database delete/reset nahi hoti. Backup .runtime/backups/ mein banta hai.

Optional cloud AI ke liye backend/.env mein AI_PROVIDER=gemini aur apni GEMINI_API_KEY configure karke restart karo. Keys UI mein mat daalo. Local default draft offline rules se banta hai; cloud OCR/STT unavailable hone par clear failure dikhega.

## AASPAS Pay demo

1. Doctor completes the reviewed consultation and prescription, then explicitly checks the itemized charges and selects **Request Payment**. Finalizing alone does not create a bill.
2. Open the patient phone companion on a phone and laptop connected to the same clinic Wi-Fi. The local API handoff works without WAN/internet; the 19.2 kHz beacon remains an arrival signal and does not carry bill data.
3. The phone shows an incoming bill, clinic/encounter details, expiry, and patient accept/reject controls. Confirming in this prototype records a **simulation only**; it does not contact UPI or move money.
4. For a disconnected-phone demo, first open the request online so the phone caches it. Then turn off the phone network and choose **Use simulated offline balance**. The synthetic balance and **SIMULATED · PENDING SYNC** receipt live in that browser's local storage. Reconnect to the clinic app to reconcile the demo record. A newly-created bill cannot reach a fully disconnected phone through the existing tone.

## Problem aaye to

- Port occupied: purana manually started service stop karo; launcher unrelated process kill nahi karta.
- Backend unavailable: runtime.html aur .runtime/backend.log dekho.
- Startup failed: .runtime/launcher.log aur launcher-error.log dekho.
- Arrival pending: silent mode mein expected hai; fake arrival bypass nahi hai.
- Phone IP changed: ~/sehat_sutra/aaspas.env mein host update karo; config private rakho.
- Original source .runtime/backups/original-source.zip aur SQLite .runtime/backups/original.db mein preserved hain. Running database overwrite mat karo.

Developer checks:

```powershell
.\setup_demo.ps1 -Dev
.\.venv\Scripts\python.exe tools\test_all.py
npm install
npm run test:browser
```

Tests fresh databases use karte hain; canonical patient records untouched rehte hain. Reports/screenshots artifacts/ mein milenge.
