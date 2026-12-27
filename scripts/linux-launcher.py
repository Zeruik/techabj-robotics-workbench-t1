#!/usr/bin/python3 -I
"""Local, read-only launcher for the installed workbench."""
import argparse
import base64
import hashlib
import http.client
import json
import platform
import urllib.parse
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

    def reply(self, status, data=b""):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def do_POST(self):
        if self.path != "/api/ask":
            return self.reply(501)
        if (self.headers.get_all("Host") != [self.server.host] or
                self.headers.get_all("Origin") != ["http://" + self.server.host] or
                self.headers.get("Sec-Fetch-Site") == "cross-site" or
                self.headers.get("Content-Type") != "application/json" or
                self.headers.get("X-T1") != "ask"):
            return self.reply(403)
        conn = None
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 524288:
                return self.reply(413)
            item = json.loads(self.rfile.read(size))
            url = urllib.parse.urlsplit(item["endpoint"])
            local = url.scheme == "http" and url.hostname in ("127.0.0.1", "::1")
            key = item["key"]
            if (not url.hostname or url.username is not None or url.query or url.fragment or
                    not (local or url.scheme == "https") or not isinstance(key, str) or
                    len(key) > 4096 or not key.isascii() or "\r" in key or "\n" in key or
                    not isinstance(item["payload"], dict)):
                return self.reply(400)
            headers = {"Content-Type": "application/json"}
            if item["auth"] == "anthropic":
                headers.update({"x-api-key": key, "anthropic-version": "2023-06-01"})
            elif item["auth"] == "bearer":
                if key:
                    headers["Authorization"] = "Bearer " + key
            else:
                return self.reply(400)
            cls = http.client.HTTPConnection if local else http.client.HTTPSConnection
            conn = cls(url.hostname, url.port, timeout=90)
            conn.request("POST", url.path or "/", json.dumps(item["payload"]), headers)
            response = conn.getresponse()
            if response.status != 200:
                return self.reply(response.status if 400 <= response.status < 600 else 502)
            data = response.read(2097153)
            if len(data) > 2097152:
                return self.reply(502)
            json.loads(data)
            return self.reply(200, data)
        except (TypeError, AttributeError, ValueError, KeyError, RecursionError):
            return self.reply(400)
        except (OSError, http.client.HTTPException):
            return self.reply(502)
        finally:
            if conn:
                conn.close()

    def do_GET(self):
        host = self.server.host
        if (self.headers.get_all("Host") != [host] or
                self.headers.get("Origin", "http://" + host) != "http://" + host or
                self.headers.get("Sec-Fetch-Site") == "cross-site"):
            return self.send_error(403)
        path = self.path.partition("?")[0]
        if path == "/api/system":
            return self.reply(200, json.dumps({
                "os": platform.freedesktop_os_release().get("PRETTY_NAME", "Linux"),
                "arch": platform.machine(), "version": "@VERSION@",
                "ros": [x for x in ("humble", "jazzy") if Path("/opt/ros", x, "setup.bash").exists()]
            }).encode())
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
