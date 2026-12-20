"""Claude's tool to update Wahab's private holdings without them ever appearing in this public repo.

Usage:
  python scripts/send_update.py update.json            # encrypt and print the payload
  python scripts/send_update.py update.json --send     # encrypt and start the "Update holdings" workflow (needs gh)

update.json: {"op": "merge" | "replace", "holdings": [...], "plan": {...}?, "appKey": "..."?}
Holdings format is the same as the app's import code. Merge replaces a stock's position rows,
matches manual assets by name, and adds new dividends.
"""
import base64, json, os, pathlib, subprocess, sys
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ROOT = pathlib.Path(__file__).resolve().parent.parent


def encrypt(text: str, pem: bytes) -> str:
    pub = serialization.load_pem_public_key(pem)
    key, iv = AESGCM.generate_key(bit_length=256), os.urandom(12)
    c = AESGCM(key).encrypt(iv, text.encode(), None)
    k = pub.encrypt(key, padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
    b = lambda x: base64.b64encode(x).decode()
    return base64.b64encode(json.dumps({"k": b(k), "iv": b(iv), "c": b(c)}).encode()).decode()


def main():
    src = pathlib.Path(sys.argv[1]).read_text()
    json.loads(src)  # validate
    payload = encrypt(src, (ROOT / "worker" / "admin_public.pem").read_bytes())
    if "--send" in sys.argv:
        subprocess.run(["gh", "api", "-X", "POST", "repos/Xormad/porto/actions/workflows/admin.yml/dispatches",
                        "-f", "ref=main", "-f", f"inputs[payload]={payload}"], check=True)
        print("sent")
    else:
        print(payload)


if __name__ == "__main__":
    main()
