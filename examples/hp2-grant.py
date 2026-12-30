#!/usr/bin/env python3
"""
Self-contained hp2.1 grant example (mirrors docs/IMPLEMENTER-GUIDE.md §5 Python).
Default: production hp2.1. Legacy hp2: --legacy-hp2 or LEGACY_HP2=1.

Private key: set HP2_GRANT_PRIVATE_KEY (not a CLI flag — avoids ps/history leaks).

  pip install 'eth-account==0.14.0'
  python3 examples/hp2-grant.py --vector stream-watch-btc10
  export HP2_GRANT_PRIVATE_KEY=0x...
  python3 examples/hp2-grant.py --legacy-hp2 --vector stream-basic
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from eth_account import Account
from eth_account.messages import encode_defunct

ROOT = Path(__file__).resolve().parent.parent


def build_hp21_message_utf8(tx_hash: str, route: str, watch_id: str, ts: int) -> str:
    return (
        f"X403-HP-2.1 grant\n"
        f"tx: {tx_hash.lower()}\n"
        f"route: {route}\n"
        f"watch: {watch_id}\n"
        f"ts: {ts}"
    )


def build_hp21_grant_header(
    tx_hash: str, route: str, watch_id: str, ts: int, private_key: str
) -> str:
    message = build_hp21_message_utf8(tx_hash, route, watch_id, ts)
    signed = Account.sign_message(encode_defunct(text=message), private_key=private_key)
    return f"hp2.1.{tx_hash}.{ts}.{signed.signature.to_0x_hex()}"


def build_hp2_message_utf8(tx_hash: str, route: str, ts: int) -> str:
    return (
        f"X403-HP-2 grant\n"
        f"tx: {tx_hash.lower()}\n"
        f"route: {route}\n"
        f"ts: {ts}"
    )


def build_hp2_grant_header(tx_hash: str, route: str, ts: int, private_key: str) -> str:
    message = build_hp2_message_utf8(tx_hash, route, ts)
    signed = Account.sign_message(encode_defunct(text=message), private_key=private_key)
    return f"hp2.{tx_hash}.{ts}.{signed.signature.to_0x_hex()}"


def find_vector(vector_id: str, legacy: bool) -> dict:
    doc = json.loads((ROOT / "test-vectors/signatures.json").read_text(encoding="utf-8"))
    scheme = "hp2" if legacy else "hp2.1"
    vectors = doc.get("schemes", {}).get(scheme, {}).get("vectors", [])
    vector = next((v for v in vectors if v["id"] == vector_id), None)
    if not vector:
        raise SystemExit(f"unknown {scheme} vector: {vector_id}")
    return vector


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--vector", help="test-vectors/signatures.json vector id")
    parser.add_argument("--tx")
    parser.add_argument("--route", default="/v1/stream")
    parser.add_argument("--watch", default="w_btc_10_1h")
    parser.add_argument("--ts", type=int)
    parser.add_argument(
        "--legacy-hp2",
        action="store_true",
        help="legacy hp2 (watch not in signed message)",
    )
    args = parser.parse_args()

    legacy = args.legacy_hp2 or os.environ.get("LEGACY_HP2") == "1"

    tx = args.tx
    route = args.route
    watch_id = args.watch
    ts = args.ts
    key = None

    if args.vector:
        vector = find_vector(args.vector, legacy)
        tx = vector["txHash"]
        route = vector["route"]
        ts = int(vector["ts"])
        if vector.get("watchId"):
            watch_id = vector["watchId"]
        key = json.loads((ROOT / "test-vectors/keys.json").read_text(encoding="utf-8"))["privateKey"]
    else:
        key = os.environ.get("HP2_GRANT_PRIVATE_KEY") or os.environ.get("GRANT_PRIVATE_KEY")
        if not key or not str(key).strip():
            print(
                "Set HP2_GRANT_PRIVATE_KEY (or GRANT_PRIVATE_KEY) in the environment.",
                file=sys.stderr,
            )
            parser.print_help()
            return 2
        key = str(key).strip()

    if not tx or ts is None or not key:
        parser.print_help()
        return 2

    if legacy:
        grant = build_hp2_grant_header(tx, route, ts, key)
        message = build_hp2_message_utf8(tx, route, ts)
        print(json.dumps({"scheme": "hp2", "grant": grant, "messageUtf8": message}, indent=2))
        return 0

    grant = build_hp21_grant_header(tx, route, watch_id, ts, key)
    message = build_hp21_message_utf8(tx, route, watch_id, ts)
    print(
        json.dumps(
            {"scheme": "hp2.1", "watchId": watch_id, "grant": grant, "messageUtf8": message},
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())