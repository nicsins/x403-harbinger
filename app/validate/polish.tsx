"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export const MUSIC_STORAGE_KEY = "x403-validate-music";
export const MUSIC_VOLUME = 0.15;

/**
 * Small speaker toggle. Off by default. The audio element gets its src only on the first
 * user gesture (preload="none"). A remembered "on" never starts playback by itself: the
 * toggle shows "on" and playback resumes on the next click, tap or key press on the page.
 */
export function MusicToggle({ src }: { src: string | null }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [wanted, setWanted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const wantedRef = useRef(false);
  const playingRef = useRef(false);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(MUSIC_STORAGE_KEY) === "on") {
        wantedRef.current = true;
        setWanted(true);
      }
    } catch {
      /* storage blocked: stay off */
    }
  }, []);

  const remember = (on: boolean) => {
    try {
      window.localStorage.setItem(MUSIC_STORAGE_KEY, on ? "on" : "off");
    } catch {
      /* ignore */
    }
  };

  const start = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio || !src) return;
    if (!audio.getAttribute("src")) {
      audio.setAttribute("src", src);
      audio.load();
    }
    audio.loop = true;
    audio.volume = MUSIC_VOLUME;
    try {
      await audio.play();
      playingRef.current = true;
      setPlaying(true);
    } catch {
      playingRef.current = false;
      setPlaying(false);
    }
  }, [src]);

  const stop = useCallback(() => {
    audioRef.current?.pause();
    playingRef.current = false;
    setPlaying(false);
  }, []);

  // Remembered "on": resume only after a real user gesture.
  useEffect(() => {
    if (!src) return;
    const resume = (e: Event) => {
      if (!wantedRef.current || playingRef.current) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("[data-music-toggle]")) return; // the toggle handles its own click
      if (e instanceof KeyboardEvent && (e.key === "Tab" || e.key === "Shift" || e.metaKey || e.ctrlKey || e.altKey)) return;
      void start();
    };
    window.addEventListener("pointerdown", resume, { passive: true });
    window.addEventListener("keydown", resume);
    return () => {
      window.removeEventListener("pointerdown", resume);
      window.removeEventListener("keydown", resume);
    };
  }, [src, start]);

  if (!src) return null;

  const onClick = () => {
    if (playing) {
      stop();
      wantedRef.current = false;
      setWanted(false);
      remember(false);
    } else {
      wantedRef.current = true;
      setWanted(true);
      remember(true);
      void start();
    }
  };

  const label = playing
    ? "Turn off background music"
    : wanted
      ? "Play background music (on, paused until you interact)"
      : "Turn on background music";

  return (
    <>
      <button
        type="button"
        className="vp-music"
        data-music-toggle=""
        data-playing={playing ? "true" : "false"}
        aria-pressed={wanted}
        aria-label={label}
        title={label}
        onClick={onClick}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          <path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" />
          {wanted ? (
            <>
              <path d="M16 8.5a5 5 0 0 1 0 7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              <path d="M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </>
          ) : (
            <path d="M16.5 9.5l5 5m0-5l-5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          )}
        </svg>
      </button>
      <audio ref={audioRef} preload="none" loop aria-hidden="true" />
    </>
  );
}

/**
 * Prism's panda mascot (sprite sheets served from /validate-art). Idle loop by default;
 * plays the one-shot celebration sheet when `celebrate` changes to a new non-zero value.
 * Decorative only.
 */
export function PandaMascot({ celebrate }: { celebrate: number }) {
  const [cheering, setCheering] = useState(false);
  useEffect(() => {
    if (celebrate <= 0) {
      setCheering(false);
      return;
    }
    setCheering(true);
    const t = window.setTimeout(() => setCheering(false), 1500);
    return () => window.clearTimeout(t);
  }, [celebrate]);
  return (
    <span
      className={"prism-panda" + (cheering ? " is-celebrating" : "")}
      data-celebrating={cheering ? "true" : "false"}
      aria-hidden="true"
    />
  );
}
