import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isCelebratoryReport } from "../lib/validate-ui";
import { resolveValidateMusicSrc } from "../lib/validate-music";

test("music slot: hidden when no file and no env", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vp-"));
  assert.equal(resolveValidateMusicSrc({}, dir), null);
});

test("music slot: shown when public/audio/validate-loop.mp3 exists", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vp-"));
  mkdirSync(path.join(dir, "audio"));
  writeFileSync(path.join(dir, "audio", "validate-loop.mp3"), Buffer.alloc(16));
  assert.equal(resolveValidateMusicSrc({}, dir), "/audio/validate-loop.mp3");
});

test("music slot: env override, off switch, and rejects unsafe values", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vp-"));
  assert.equal(resolveValidateMusicSrc({ NEXT_PUBLIC_VALIDATE_MUSIC_SRC: "/audio/custom.mp3" }, dir), "/audio/custom.mp3");
  assert.equal(resolveValidateMusicSrc({ NEXT_PUBLIC_VALIDATE_MUSIC_SRC: "off" }, dir), null);
  assert.equal(resolveValidateMusicSrc({ NEXT_PUBLIC_VALIDATE_MUSIC_SRC: "javascript:alert(1)" }, dir), null);
  assert.equal(resolveValidateMusicSrc({ NEXT_PUBLIC_VALIDATE_MUSIC_SRC: "//evil.example/x.mp3" }, dir), null);
});

test("celebration only for complete reports with zero MUST fails and a MUST pass", () => {
  const mk = (fail: number, pass: number, partial = false) => ({ meta: { partial }, report: { counts: { MUST: { fail, pass } } } });
  assert.equal(isCelebratoryReport(mk(0, 12)), true);
  assert.equal(isCelebratoryReport(mk(1, 12)), false);
  assert.equal(isCelebratoryReport(mk(0, 12, true)), false);
  assert.equal(isCelebratoryReport(mk(0, 0)), false);
  assert.equal(isCelebratoryReport(null), false);
});
