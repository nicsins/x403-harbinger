import { test } from "node:test";
import assert from "node:assert/strict";
import { isValidGrant } from "../lib/grant";
import { MemoryGrantStore } from "../lib/grant-store";

// Red-team HIGH-2 hotfix: the watch-less crawl gate must fail closed.
const TX = "0x" + "ab".repeat(32);
const ZERO_SIG = "0x" + "0".repeat(130);
const now = () => Math.floor(Date.now() / 1000);

test("crawl gate rejects hp2.1 with a zero signature", async () => {
  assert.equal(await isValidGrant(`hp2.1.${TX}.${now()}.${ZERO_SIG}`, { store: new MemoryGrantStore() }), false);
});

test("crawl gate rejects legacy hp2 / hp1 / demo / empty", async () => {
  for (const raw of [`hp2.${TX}.${now()}.${ZERO_SIG}`, `hp1.${TX}`, "hp1.demo", "", null, undefined]) {
    assert.equal(await isValidGrant(raw as string | null | undefined, { store: new MemoryGrantStore() }), false);
  }
});

test("crawl gate never touches the store (no 500 on store errors)", async () => {
  const throwing = new Proxy({}, { get: () => () => { throw new Error("store down"); } }) as unknown as MemoryGrantStore;
  assert.equal(await isValidGrant(`hp2.1.${TX}.${now()}.${ZERO_SIG}`, { store: throwing }), false);
});
