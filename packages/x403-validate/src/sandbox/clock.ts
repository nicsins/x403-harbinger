/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
export type Clock = {
  now: () => number;
  set: (ms: number) => void;
  advance: (ms: number) => void;
};

export function createClock(startMs = Date.now()): Clock {
  let t = startMs;
  return {
    now: () => t,
    set: (ms) => {
      t = ms;
    },
    advance: (delta) => {
      t += delta;
    },
  };
}