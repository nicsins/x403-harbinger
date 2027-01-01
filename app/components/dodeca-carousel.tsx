"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { CarouselFace } from "@/lib/carousel-faces";
import { FACE_SIZE, FACE_TARGETS, FACE_TRANSFORMS } from "@/lib/dodeca-geometry";
import "./dodeca-carousel.css";

/** Seconds each face stays in front, including the roll. Nic asked for a slow, calm roll. */
const HOLD_MS = 5600;
const ROLL_MS = 1500;

type Q = [number, number, number, number]; // x, y, z, w
type M3 = readonly number[];

function quatFromMat(m: M3): Q {
  const m00 = m[0]!, m01 = m[1]!, m02 = m[2]!;
  const m10 = m[3]!, m11 = m[4]!, m12 = m[5]!;
  const m20 = m[6]!, m21 = m[7]!, m22 = m[8]!;
  const tr = m00 + m11 + m22;
  let q: Q;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }
  const n = Math.hypot(...q) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

function slerp(a: Q, b: Q, t: number): Q {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let bb = b;
  if (d < 0) {
    bb = [-b[0], -b[1], -b[2], -b[3]];
    d = -d;
  }
  if (d > 0.9995) {
    const r: Q = [
      a[0] + (bb[0] - a[0]) * t,
      a[1] + (bb[1] - a[1]) * t,
      a[2] + (bb[2] - a[2]) * t,
      a[3] + (bb[3] - a[3]) * t,
    ];
    const n = Math.hypot(...r) || 1;
    return [r[0] / n, r[1] / n, r[2] / n, r[3] / n];
  }
  const th = Math.acos(d);
  const s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s;
  const wb = Math.sin(t * th) / s;
  return [a[0] * wa + bb[0] * wb, a[1] * wa + bb[1] * wb, a[2] * wa + bb[2] * wb, a[3] * wa + bb[3] * wb];
}

function cssFromQuat(q: Q): string {
  const [x, y, z, w] = q;
  const r = (n: number) => Math.round(n * 1e6) / 1e6;
  // rotation matrix, emitted column-major for matrix3d
  const m00 = 1 - 2 * (y * y + z * z), m01 = 2 * (x * y - z * w), m02 = 2 * (x * z + y * w);
  const m10 = 2 * (x * y + z * w), m11 = 1 - 2 * (x * x + z * z), m12 = 2 * (y * z - x * w);
  const m20 = 2 * (x * z - y * w), m21 = 2 * (y * z + x * w), m22 = 1 - 2 * (x * x + y * y);
  return `matrix3d(${r(m00)}, ${r(m10)}, ${r(m20)}, 0, ${r(m01)}, ${r(m11)}, ${r(m21)}, 0, ${r(m02)}, ${r(m12)}, ${r(m22)}, 0, 0, 0, 0, 1)`;
}

const TARGET_QUATS: Q[] = FACE_TARGETS.map(quatFromMat);
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function useMedia(query: string, initial = false) {
  const [match, setMatch] = useState(initial);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return match;
}

function FaceText({ face }: { face: CarouselFace }) {
  return (
    <span className="dodeca-face-text" aria-hidden="true">
      <span className="dodeca-face-kind">{face.kindLabel}</span>
      {face.kind === "pair" ? (
        <span className="dodeca-face-pair">
          <span>{face.faceLines[0]}</span>
          <span className="dodeca-face-link">↔</span>
          <span>{face.faceLines[2]}</span>
        </span>
      ) : (
        <span className="dodeca-face-legs">
          {face.faceLines.map((l) => (
            <span key={l}>{l}</span>
          ))}
        </span>
      )}
      <span className="dodeca-face-window">{face.windowLabel}</span>
    </span>
  );
}

export function DodecaCarousel({ faces, note }: { faces: readonly CarouselFace[]; note: string }) {
  const n = faces.length;
  const uid = useId();
  const reduced = useMedia("(prefers-reduced-motion: reduce)");
  const narrow = useMedia("(max-width: 719px)");
  const [weak, setWeak] = useState(false);
  const [active, setActive] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [hover, setHover] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [inView, setInView] = useState(true);
  const [tabHidden, setTabHidden] = useState(false);
  const solidRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLElement>(null);
  const current = useRef<Q>(TARGET_QUATS[0]!);
  const raf = useRef<number | null>(null);
  const shown = picked ?? active;

  useEffect(() => {
    const nav = navigator as Navigator & { deviceMemory?: number };
    const cores = nav.hardwareConcurrency ?? 8;
    const mem = nav.deviceMemory ?? 8;
    if (cores <= 2 || mem <= 2) setWeak(true);
  }, []);

  const flat = narrow || weak;

  // Pause when the carousel scrolls out of view or the tab is hidden.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => setInView(entries[0]?.isIntersecting ?? true), { threshold: 0.2 });
    io.observe(el);
    const vis = () => setTabHidden(document.hidden);
    document.addEventListener("visibilitychange", vis);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", vis);
    };
  }, []);

  const autoPaused = hover || focusWithin || userPaused || picked !== null || !inView || tabHidden;

  useEffect(() => {
    if (reduced || autoPaused) return;
    const id = window.setInterval(() => {
      setActive((i) => (i + 1) % n);
    }, HOLD_MS);
    return () => window.clearInterval(id);
  }, [reduced, autoPaused, n]);

  // Roll the solid so the shown face comes to the front.
  useEffect(() => {
    const el = solidRef.current;
    if (!el || flat) return;
    const to = TARGET_QUATS[shown]!;
    if (raf.current) cancelAnimationFrame(raf.current);
    if (reduced) {
      current.current = to;
      el.style.transform = cssFromQuat(to);
      return;
    }
    const from = current.current;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / ROLL_MS);
      const q = slerp(from, to, easeInOut(t));
      current.current = q;
      el.style.transform = cssFromQuat(q);
      if (t < 1) raf.current = requestAnimationFrame(step);
      else raf.current = null;
    };
    raf.current = requestAnimationFrame(step);
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
    };
  }, [shown, reduced, flat]);

  const go = useCallback(
    (dir: 1 | -1) => {
      setPicked(null);
      setActive((i) => (i + dir + n) % n);
    },
    [n],
  );

  const pick = (i: number) => {
    setPicked(i);
    setActive(i);
  };

  const face = faces[shown]!;
  const initialTransform = cssFromQuat(TARGET_QUATS[0]!);

  return (
    <section
      ref={rootRef}
      className={`dodeca${flat ? " dodeca-flat" : ""}${reduced ? " dodeca-reduced" : ""}`}
      aria-labelledby={`${uid}-title`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocusWithin(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusWithin(false);
      }}
    >
      <div className="dodeca-head">
        <p className="tape">Watch catalog · correlation pairs and notify watches</p>
        <h2 id={`${uid}-title`} className="display dodeca-title">
          Twelve faces, one watch on each.
        </h2>
        <p className="muted dodeca-lede">
          Each side of the dodecahedron is a watch from the public catalog. It rolls slowly to the next one.
          Pick a face to read what it waits for.
        </p>
      </div>

      <div className="dodeca-body">
        <div className="dodeca-stage" >
          <div className="dodeca-glow" aria-hidden="true" />
          {flat ? (
            <div className="dodeca-card" key={face.id}>
              <FaceText face={face} />
            </div>
          ) : (
            <div className="dodeca-scene">
              <div
                ref={solidRef}
                className="dodeca-solid"
                style={{ transform: initialTransform, ["--face" as string]: `${FACE_SIZE}px` }}
              >
                {faces.map((f, i) => (
                  <button
                    type="button"
                    key={f.id}
                    className={`dodeca-face tone-${i % 6}${i === shown ? " is-front" : ""}`}
                    style={{ transform: FACE_TRANSFORMS[i] }}
                    onClick={() => pick(i)}
                    aria-label={`${f.kindLabel}: ${f.title}`}
                    aria-pressed={i === shown}
                    tabIndex={-1}
                  >
                    <FaceText face={f} />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="dodeca-detail" aria-live={autoPaused || reduced ? "polite" : "off"}>
          <p className="tape dodeca-detail-kind">{face.kindLabel}</p>
          <h3 className="display dodeca-detail-title">{face.title}</h3>
          <p className="muted">{face.thesis}</p>
          {face.conditions.length ? (
            <ul className="dodeca-conds">
              {face.conditions.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          ) : null}
          <p className="mono dodeca-meta">
            {face.windowLabel}
            {face.logicLabel ? " · " + face.logicLabel : ""}
            {" · "}
            {face.source}
          </p>
          {picked !== null ? (
            <p className="mono dodeca-held">Held on this face. Use next to keep rolling.</p>
          ) : null}
        </div>
      </div>

      <div className="dodeca-controls">
        <button type="button" className="dodeca-ctl" onClick={() => go(-1)} aria-label="Previous face">
          ‹
        </button>
        <ol className="dodeca-dots" aria-label="Choose a face">
          {faces.map((f, i) => (
            <li key={f.id}>
              <button
                type="button"
                className={`dodeca-dot${i === shown ? " on" : ""}`}
                aria-label={`${f.kindLabel}: ${f.title}`}
                aria-current={i === shown ? "true" : undefined}
                onClick={() => pick(i)}
              />
            </li>
          ))}
        </ol>
        <button type="button" className="dodeca-ctl" onClick={() => go(1)} aria-label="Next face">
          ›
        </button>
        {!reduced ? (
          <button
            type="button"
            className="dodeca-ctl dodeca-pause"
            onClick={() => setUserPaused((p) => !p)}
            aria-pressed={userPaused}
          >
            {userPaused ? "Play" : "Pause"}
          </button>
        ) : null}
      </div>
      <p className="mono dodeca-note">{note}</p>
    </section>
  );
}
