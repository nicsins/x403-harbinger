import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CAROUSEL_FACES, CAROUSEL_SOURCE_NOTE } from "../lib/carousel-faces";
import { PAIR_BOOK, WATCH_BOOK } from "../lib/agency";
import { FACE_TARGETS, FACE_TRANSFORMS } from "../lib/dodeca-geometry";

test("carousel has one catalog entry per dodecahedron face", () => {
  assert.equal(CAROUSEL_FACES.length, 12);
  assert.equal(FACE_TRANSFORMS.length, 12);
  assert.equal(FACE_TARGETS.length, 12);
  assert.equal(new Set(CAROUSEL_FACES.map((f) => f.id)).size, 12);
});

test("every face comes from the public pair book or watch book", () => {
  for (const f of CAROUSEL_FACES) {
    if (f.kind === "pair") {
      const [, a, b] = f.id.split("_");
      const p = PAIR_BOOK.find((x) => x.a === a && x.b === b);
      assert.ok(p, f.id + " is not in PAIR_BOOK");
      assert.equal(f.thesis, p!.thesis);
    } else {
      const w = WATCH_BOOK.find((x) => x.id === f.id);
      assert.ok(w, f.id + " is not in WATCH_BOOK");
      assert.equal(f.title, w!.name);
      assert.deepEqual(f.conditions, w!.legs.map((l) => l.label));
    }
  }
});

test("faces carry no prices, counts, or buy/sell wording", () => {
  const text = CAROUSEL_FACES.map((f) => [f.title, f.thesis, f.kindLabel, ...f.faceLines, ...f.conditions, f.windowLabel].join(" ")).join("\n");
  assert.doesNotMatch(text, /\bUSDC\b|\$|\bbuy\b|\bsell\b/i);
  assert.doesNotMatch(text, /example/i);
  assert.match(CAROUSEL_SOURCE_NOTE, /not live prices/);
  assert.match(CAROUSEL_SOURCE_NOTE, /Not investment advice/);
});

test("rise faces are watches with an upward leg", () => {
  const rise = CAROUSEL_FACES.filter((f) => f.kind === "rise");
  assert.ok(rise.length >= 2);
  for (const f of rise) {
    const w = WATCH_BOOK.find((x) => x.id === f.id)!;
    assert.ok(w.legs.some((l) => l.direction === "up"), f.id);
  }
});

test("target rotations are proper rotations (orthonormal, det 1)", () => {
  for (const m of FACE_TARGETS) {
    const row = (i: number) => [m[i * 3]!, m[i * 3 + 1]!, m[i * 3 + 2]!];
    const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      assert.ok(Math.abs(dot(row(i), row(j)) - (i === j ? 1 : 0)) < 1e-4);
    }
    const [a, b, c] = [row(0), row(1), row(2)];
    const det =
      a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
    assert.ok(Math.abs(det - 1) < 1e-4);
  }
});

test("carousel keeps the calm timing and accessibility hooks", () => {
  const src = readFileSync("app/components/dodeca-carousel.tsx", "utf8");
  assert.match(src, /HOLD_MS = 5600/);
  assert.match(src, /prefers-reduced-motion: reduce/);
  assert.match(src, /max-width: 719px/);
  assert.match(src, /aria-label="Next face"/);
  assert.match(src, /Pause/);
  const css = readFileSync("app/components/dodeca-carousel.css", "utf8");
  assert.match(css, /prefers-reduced-motion: reduce/);
});

test("homepage mounts the carousel without touching news or videos", () => {
  const home = readFileSync("app/home-desk.tsx", "utf8");
  assert.match(home, /<DodecaCarouselLazy/);
  assert.ok(home.indexOf("<DodecaCarouselLazy") < home.indexOf("<HarbingerNews"));
  assert.match(home, /<VideoFeeds feeds=\{VIDEO_FEEDS\} \/>/);
});
