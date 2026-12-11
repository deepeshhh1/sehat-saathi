"""Serve only public UI assets and forward /api to the local backend.

Unlike `python -m http.server`, this cannot expose .env, SQLite, source
archives, phone credentials, Python source, or directory listings on Wi-Fi.
"""
import argparse
import json
import mimetypes
import os
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
PUBLIC = {"index.html", "phone.html", "runtime.html"}
PUBLIC.update(p.relative_to(FRONTEND).as_posix() for p in (FRONTEND / "assets/js").glob("*.js"))
PUBLIC.update(p.relative_to(FRONTEND).as_posix() for p in (FRONTEND / "assets/css").glob("*.css"))
if (FRONTEND / "assets/images").exists():
    PUBLIC.update(p.relative_to(FRONTEND).as_posix() for p in (FRONTEND / "assets/images").glob("*.*"))
mimetypes.add_type("image/svg+xml", ".svg")
MAX_BODY = 24 * 1024 * 1024


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, body, content_type="application/json"):
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        self.end_headers()
        self.wfile.write(body)

    def dispatch(self):
        path = urlsplit(self.path).path
        if path.startswith("/api/"):
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                self.reply(400, b'{"detail":"Invalid content length"}')
                return
            if length < 0 or length > MAX_BODY:
                self.reply(413, b'{"detail":"Upload too large. Maximum 24 MB."}')
                return
            body = self.rfile.read(length) if length else None
            headers = {key: self.headers[key] for key in ("Authorization", "Content-Type", "Accept") if key in self.headers}
            req = Request(self.server.backend + self.path, data=body, headers=headers, method=self.command)
            try:
                with urlopen(req, timeout=65) as res:
                    self.reply(res.status, res.read(), res.headers.get("Content-Type", "application/json"))
            except HTTPError as exc:
                self.reply(exc.code, exc.read())
            except (URLError, OSError):
                self.reply(503, b'{"detail":"Backend unavailable. Open /runtime.html to check services."}')
            return
        if self.command != "GET":
            self.reply(405, b'{"detail":"Method not allowed"}')
            return
        if path == "/runtime/status":
            try:
                data = json.loads((ROOT / ".runtime/status.json").read_text(encoding="utf-8"))
                self.reply(200, json.dumps(data).encode())
            except (OSError, ValueError):
                self.reply(200, b'{"running":false,"message":"Start START_DEMO.bat","services":{}}')
            return
        if path == "/aaspas-phone.zip":
            bundle = ROOT / "artifacts/packages/aaspas-phone.zip"
            if bundle.exists():
                self.reply(200, bundle.read_bytes(), "application/zip")
            else:
                self.reply(404, b'{"detail":"Run setup_demo.ps1 to build the phone bundle"}')
            return
        name = "index.html" if path == "/" else path.lstrip("/")
        if name not in PUBLIC or not (FRONTEND / name).is_file():
            self.reply(404, b'{"detail":"Not found"}')
            return
        mime = "text/javascript" if name.endswith(".js") else mimetypes.guess_type(name)[0] or "application/octet-stream"
        self.reply(200, (FRONTEND / name).read_bytes(), mime + "; charset=utf-8")

    do_GET = dispatch
    do_POST = dispatch
    do_PUT = dispatch
    do_PATCH = dispatch
    do_DELETE = dispatch


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=5500)
    parser.add_argument("--backend-port", type=int, default=8000)
    args = parser.parse_args()
    server = ThreadingHTTPServer(("0.0.0.0", args.port), Handler)
    server.backend = f"http://127.0.0.1:{args.backend_port}"
    print(f"SEHAT SAATHI: http://127.0.0.1:{args.port}/#/login", flush=True)
    server.serve_forever()
