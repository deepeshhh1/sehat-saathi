"""Build only the listener's actual dependency set; exclude laptop credentials."""
from pathlib import Path
import argparse
import socket
import zipfile

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--host", default=None)
args = parser.parse_args()


def detect_host_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except Exception:
        return "192.168.1.40"


target_host = args.host or detect_host_ip()

files = {
    "patient_listener.py": ROOT / "aaspas/patient_listener.py",
    "aaspas_config.py": ROOT / "aaspas/config.py",
    "aaspas.env.example": ROOT / "phone/aaspas.env.example",
    "requirements.txt": ROOT / "phone/requirements.txt",
    "setup_phone.sh": ROOT / "phone/setup_phone.sh",
    "start_aaspas_listener.sh": ROOT / "phone/start_aaspas_listener.sh",
    "README.md": ROOT / "phone/README.md",
}
destination = ROOT / "artifacts/packages/aaspas-phone.zip"
destination.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED) as archive:
    for name, source in files.items():
        content = source.read_text(encoding="utf-8").replace("\r\n", "\n")
        if name == "aaspas.env.example":
            content = content.replace("192.168.1.40", target_host)
        archive.writestr(name, content)
print("[OK] Phone-only bundle: artifacts/packages/aaspas-phone.zip")

