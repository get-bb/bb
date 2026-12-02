"""The Hello API's whoami again, in Python, to show the protocol needs no TypeScript.

It verifies the caller token as docs/protocol/2-calls.md demands: an EdDSA JWT signed by a key
from BB_JWKS_URL, not expired, with `aud` equal to BB_APP and `op` equal to the operation asked
for. Standard library only, and `cryptography` for Ed25519.
"""
import base64
import json
import os
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

API = "test.bb.whoamipy"
APP = os.environ["BB_APP"]
JWKS_URL = os.environ["BB_JWKS_URL"]
keys = {}
fetched_at = 0.0
lock = threading.Lock()


def b64(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def refresh_keys():
    global fetched_at
    with lock:
        if time.time() - fetched_at < 5:
            return
        fetched_at = time.time()
        try:
            with urllib.request.urlopen(JWKS_URL, timeout=5) as response:
                for jwk in json.load(response).get("keys", []):
                    if jwk.get("kty") == "OKP" and jwk.get("crv") == "Ed25519":
                        keys[jwk["kid"]] = Ed25519PublicKey.from_public_bytes(b64(jwk["x"]))
        except OSError:
            pass


def verify(token, operation):
    """The token's claims if it may make this call, else None."""
    try:
        head, body, signature = token.split(".")
        header = json.loads(b64(head))
        if header.get("alg") != "EdDSA":
            return None
        if header.get("kid") not in keys:
            refresh_keys()
        key = keys.get(header.get("kid"))
        if key is None:
            return None
        key.verify(b64(signature), f"{head}.{body}".encode())
        claims = json.loads(b64(body))
    except (ValueError, InvalidSignature, KeyError):
        return None
    if not isinstance(claims.get("exp"), (int, float)) or claims["exp"] <= time.time():
        return None
    if claims.get("aud") != APP or claims.get("op") != f"{API}/{operation}":
        return None
    return claims


class Handler(BaseHTTPRequestHandler):
    def send(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/bb/health":
            return self.send(200, {"ok": True})
        self.send(404, {"error": {"name": "NotFound", "message": "Nothing here."}})

    def do_POST(self):
        operation = self.path.removeprefix("/bb/op/")
        if not self.path.startswith("/bb/op/") or operation not in ("whoami", "broken"):
            return self.send(404, {"error": {"name": "NotFound", "message": "No such operation."}})
        claims = verify(self.headers.get("bb-caller", ""), operation)
        if claims is None:
            return self.send(401, {"error": {"name": "Unauthenticated", "message": "No."}})
        self.rfile.read(int(self.headers.get("content-length", "0")))
        if operation == "broken":
            return self.send(500, {"error": {"name": "Oops", "message": "This one always fails."}})
        self.send(200, {"name": claims["name"], "role": claims["role"], "pid": os.getpid()})

    def log_message(self, *args):
        pass


server = ThreadingHTTPServer(("127.0.0.1", int(os.environ["PORT"])), Handler)
print(f"whoami-py listening on {os.environ['PORT']}", flush=True)
try:
    server.serve_forever()
except KeyboardInterrupt:
    sys.exit(0)
