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

import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ValidateSandbox } from "../app/validate/sandbox";
import { REQUEST_DEADLINE_MS, RUN_DEADLINE_MS } from "../lib/validate-ssrf";

function renderPage(probeEnabled: boolean): string {
  const g = globalThis as unknown as { React?: typeof React };
  const previousReact = g.React;
  g.React = React;
  try {
    return renderToStaticMarkup(createElement(ValidateSandbox, { probeEnabled }));
  } finally {
    if (previousReact === undefined) delete g.React;
    else g.React = previousReact;
  }
}

function disclosure(html: string): string {
  const m = html.match(/<section[^>]*aria-label="What this tool sends and stores"[^>]*>([\s\S]*?)<\/section>/);
  assert.ok(m, "disclosure section is rendered");
  return m[1].replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
}

test("enabled probe disclosure describes live behavior without stale copy", () => {
  const html = renderPage(true);
  const text = disclosure(html);
  for (const content of [html, text]) {
    assert.doesNotMatch(content, /coming soon|once enabled/i);
  }
  assert.match(text, /Probe mode \(live now\):/);
  assert.match(text, /discovery documents and unsigned x403 challenge over HTTPS/);
  assert.match(text, /unpaid, read-only requests/);
  assert.match(text, /no wallet, signatures, grants, or any of your headers/);
  assert.match(text, /Your input and the report are not saved; only temporary rate-limit counters are kept/);
  assert.ok(text.includes(`A probe run stops after ${RUN_DEADLINE_MS / 1000} seconds`));
  assert.ok(text.includes(`whole request ends within ${REQUEST_DEADLINE_MS / 1000} seconds`));
  assert.match(text, /Private, loopback, link-local, and cloud metadata addresses are blocked, as is this tool's own host/);
});

test("disabled probe disclosure says probing is off", () => {
  const text = disclosure(renderPage(false));
  assert.match(text, /Probe mode \(disabled\): live endpoint probing is currently turned off and sends no requests/);
  assert.doesNotMatch(text, /coming soon|once enabled|Probe mode \(live now\)/i);
});
