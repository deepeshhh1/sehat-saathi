#!/data/data/com.termux/files/usr/bin/bash
set -eu
cd "$(dirname "$0")"
if [ -z "${1:-}" ]; then
  echo 'Usage: bash setup_phone.sh <LAPTOP_WIFI_IP>'
  exit 1
fi
case "$1" in *[!0-9.]*|127.*|0.0.0.0) echo 'Use the laptop Wi-Fi IPv4, not localhost.'; exit 1;; esac
pkg install python python-numpy portaudio curl util-linux termux-api -y
python -m pip install -r requirements.txt
if [ ! -f aaspas.env ]; then
  sed "s/192.168.1.40/$1/" aaspas.env.example > aaspas.env
fi
chmod 600 aaspas.env
python -c 'import numpy, sounddevice; print(sounddevice.query_devices()); assert any(d["max_input_channels"] > 0 for d in sounddevice.query_devices()), "No microphone input device. Preserve/configure your working PortAudio audio backend before proceeding."'
mkdir -p "$HOME/.termux/boot"
chmod 700 "$HOME/.termux/boot"
# Copy the supervisor plus a quoted private-runtime location. Never run from Downloads.
printf '#!/data/data/com.termux/files/usr/bin/bash\nexport AASPAS_PROJECT_DIR=%q\nexec bash %q --supervise\n' "$PWD" "$PWD/start_aaspas_listener.sh" > "$HOME/.termux/boot/start_aaspas_listener.sh"
chmod 700 "$HOME/.termux/boot/start_aaspas_listener.sh"
echo '[OK] Boot supervisor installed. Open Termux:Boot once; grant microphone permission.'
echo '[TEST] python patient_listener.py --no-diag'
echo '[TEST] After foreground detection succeeds, stop it, reboot, and test with screen locked.'

