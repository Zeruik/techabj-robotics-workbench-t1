#!/usr/bin/python3 -I
"""Local, read-only launcher for the installed workbench."""
import argparse
import base64
import hashlib
import os
import re
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path("/usr/share/techabj-t1/www")
TYPES = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript",
    ".css": "text/css", ".svg": "image/svg+xml", ".urdf": "application/xml",
    ".dae": "model/vnd.collada+xml",
}


class Handler(BaseHTTPRequestHandler):
    timeout = 10

    def log_message(self, *args):
        pass

    def do_GET(self):
        host = self.server.host
        if (self.headers.get_all("Host") != [host] or
                self.headers.get("Origin", "http://" + host) != "http://" + host or
                self.headers.get("Sec-Fetch-Site") == "cross-site"):
            return self.send_error(403)
        path = self.path.partition("?")[0]
        file = self.server.files.get("/index.html" if path == "/" else path)
        if not file:
            return self.send_error(404)
        data = file.read_bytes()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Content-Type", TYPES.get(file.suffix, "text/plain; charset=utf-8"))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", self.server.policy)
        self.end_headers()
        if self.command == "GET":
            self.wfile.write(data)

    do_HEAD = do_GET


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", action="version", version="TECHABJ T1 @VERSION@")
    parser.add_argument("--no-browser", action="store_true")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--draft", action="store_true")
    modes.add_argument("--lab", action="store_true")
    args = parser.parse_args()
    query = "?draft=1" if args.draft else "?lab=1" if args.lab else ""
    script = re.search(r"<script>(.*?)</script>", (ROOT / "index.html").read_text(), re.S)[1]
    digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        server.files = {"/" + str(p.relative_to(ROOT)): p for p in ROOT.rglob("*")
                        if p.is_file() and p.resolve() == p}
        server.policy = (
            f"default-src 'none'; script-src 'self' 'sha256-{digest}'; "
            "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
            "connect-src 'self' blob:; worker-src 'self' blob:; base-uri 'none'; "
            "frame-ancestors 'none'; form-action 'none'"
        )
        server.host = "127.0.0.1:" + str(server.server_port)
        url = "http://" + server.host + "/" + query
        print(url, flush=True)
        print("Press Ctrl+C to stop.", flush=True)
        if not args.no_browser and (os.getenv("DISPLAY") or os.getenv("WAYLAND_DISPLAY")):
            subprocess.Popen(["xdg-open", url])
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
