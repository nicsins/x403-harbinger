#!/usr/bin/env python3
"""
Self-contained hp2 grant example (mirrors docs/IMPLEMENTER-GUIDE.md §5 Python).
Requires eth-account 0.14.x for signature.to_0x_hex().

  pip install 'eth-account==0.14.0'
  python3 examples/hp2-grant.py --vector stream-basic
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from eth_account import Account
from eth_account.messages import encode_defunct

ROOT = Path(__file__).resolve().parent.parent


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


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--vector", help="test-vectors/signatures.json vector id")
    parser.add_argument("--tx")
    parser.add_argument("--route", default="/v1/stream")
    parser.add_argument("--ts", type=int)
    parser.add_argument("--private-key")
    args = parser.parse_args()

    tx = args.tx
    route = args.route
    ts = args.ts
    key = args.private_key

    if args.vector:
        doc = json.loads((ROOT / "test-vectors/signatures.json").read_text(encoding="utf-8"))
        vectors = doc.get("vectors")
        if not vectors and "schemes" in doc:
            vectors = doc["schemes"].get("hp2", {}).get("vectors", [])
        vector = next((v for v in (vectors or []) if v["id"] == args.vector), None)
        if not vector:
            print(f"unknown vector: {args.vector}", file=sys.stderr)
            return 2
        tx = vector["txHash"]
        route = vector["route"]
        ts = int(vector["ts"])
        if not key:
            key = json.loads((ROOT / "test-vectors/keys.json").read_text(encoding="utf-8"))["privateKey"]

    if not tx or ts is None or not key:
        parser.print_help()
        return 2

    grant = build_hp2_grant_header(tx, route, ts, key)
    message = build_hp2_message_utf8(tx, route, ts)
    print(json.dumps({"grant": grant, "messageUtf8": message}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())