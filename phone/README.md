# AASPAS phone runtime

This archive contains the existing real FFT/SNR listener, shared configuration reader, and boot supervisor only. It has no FastAPI, database, doctor JWT/password, or Windows runtime.

One time: install Termux, Termux:Boot, and the separate Termux:API Android app from the same distribution. Open Termux:Boot once and allow notifications for Termux:API. In Termux run `pkg install unzip`, `termux-setup-storage`, then:

```sh
mkdir -p ~/sehat_sutra
unzip ~/storage/downloads/aaspas-phone.zip -d ~/sehat_sutra
cd ~/sehat_sutra
bash setup_phone.sh <LAPTOP_WIFI_IP>
python patient_listener.py --no-diag
```

Replace `<LAPTOP_WIFI_IP>` with the address printed by the laptop launcher. Grant microphone permission. The setup stops explicitly if PortAudio has no input device: a package install cannot prove Android microphone availability. Preserve the previously working device audio setup, then rerun. No replacement or simulated detector is used.

Once foreground acoustic detection and backend HMAC verification succeed, stop the manual listener with Ctrl+C, reboot the phone, leave Termux closed, lock the screen, and approach the beacon. Inspect `~/aaspas_listener.log` afterwards. Review battery/autostart restrictions for Termux and Termux:Boot on your device. Network failures retry automatically; only a real acoustic detection initiates a signed check-in.

Change the Wi-Fi host later in `~/sehat_sutra/aaspas.env`. Keep this file private (`chmod 600`). This demo uses a synthetic file-based HMAC credential; it is not an Android Keystore/secure-element production credential. Laptop speaker output, microphone response at 19.2 kHz, Android boot execution, and locked-screen survival must each be physically tested.

Official boot instructions: https://github.com/termux/termux-boot

## AASPAS Pay phone companion

The same background listener checks the clinic laptop for a pending bill every two seconds. After verifying the signed request, it posts a Termux:API notification whose tap action opens the configured `AASPAS_PHONE_URL?intent_id=...` on the laptop LAN address. Set `AASPAS_PHONE_URL` in `aaspas.env` to the current laptop Wi-Fi IPv4, for example `http://192.168.1.40:5500/phone.html`; localhost never works from the phone. The phone page marks the request ready only after it has loaded the intended bill. The patient still reviews the itemized bill and explicitly accepts or rejects it; the listener never approves payment. Termux, Termux:API, and notification permission must be active for this handoff.

For the normal demo, connect phone and laptop to the same clinic Wi-Fi; WAN access is not required for the local app/API handoff. The 19.2 kHz signal is used only for arrival verification and carries no bill data. The prototype payment confirmation is simulated and does not move funds.

To demonstrate disconnected behavior, load the current bill in the phone browser while connected first. An unexpired cached bill can then use the opt-in synthetic demo balance; the browser stores a `SIMULATED · PENDING SYNC` receipt locally and syncs that demo record when the clinic app becomes reachable again. The tone cannot deliver a new bill to a fully disconnected phone.
