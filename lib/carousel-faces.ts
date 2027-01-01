import { INSTRUMENTS, PAIR_BOOK, WATCH_BOOK } from "@/lib/agency";

/**
 * Faces for the homepage dodecahedron carousel.
 *
 * Source of truth: the same in-repo catalog that production serves at
 * GET /v1/agency (pairs) and GET /v1/watches (watch definitions).
 * These are watch definitions, not live prints, so a face never shows a
 * current price, a measured move, or a count. Thresholds shown are the
 * watch's own trigger rules, copied from the catalog labels.
 */

export type CarouselFace = {
  id: string;
  kind: "pair" | "rise" | "watch";
  kindLabel: string;
  title: string;
  /** Short lines that fit on a pentagon face. */
  faceLines: string[];
  thesis: string;
  conditions: string[];
  windowLabel: string;
  logicLabel: string | null;
  source: string;
};

function windowLabel(minutes: number): string {
  if (minutes % 1440 === 0) {
    const d = minutes / 1440;
    return d === 1 ? "1 day window" : d + " day window";
  }
  if (minutes % 60 === 0) {
    const h = minutes / 60;
    return h === 1 ? "1 hour window" : h + " hour window";
  }
  return minutes + " minute window";
}

function ticker(id: string): string {
  const inst = INSTRUMENTS.find((i) => i.id === id);
  if (!inst) return id.toUpperCase();
  if (inst.klass === "forex") return inst.name;
  return inst.symbol.replace("-USD", "").replace("^", "");
}

function pairFace(a: string, b: string): CarouselFace {
  const p = PAIR_BOOK.find((x) => x.a === a && x.b === b);
  if (!p) throw new Error("pair not in PAIR_BOOK: " + a + "/" + b);
  const left = ticker(p.a);
  const right = ticker(p.b);
  return {
    id: "pair_" + p.a + "_" + p.b,
    kind: "pair",
    kindLabel: "Correlation pair",
    title: left + " ↔ " + right,
    faceLines: [left, "↔", right],
    thesis: p.thesis,
    conditions: [],
    windowLabel: windowLabel(p.windowMinutes),
    logicLabel: null,
    source: "/v1/agency · pairs",
  };
}

function watchFace(id: string, kind: "rise" | "watch"): CarouselFace {
  const w = WATCH_BOOK.find((x) => x.id === id);
  if (!w) throw new Error("watch not in WATCH_BOOK: " + id);
  return {
    id: w.id,
    kind,
    kindLabel: kind === "rise" ? "Rise watch" : "Join watch",
    title: w.name,
    // The face shows the watch's own name, split into short lines; the trigger labels sit in the detail panel.
    faceLines: w.name.includes(", ")
      ? w.name.split(", ").map((part, i, all) => (i < all.length - 1 ? part + "," : part))
      : [w.name],
    thesis: w.thesis,
    conditions: w.legs.map((l) => l.label),
    windowLabel: windowLabel(w.windowMinutes),
    logicLabel: w.logic === "all" ? "Notify when every condition lines up" : "Notify when any condition hits",
    source: "/v1/watches · " + w.id,
  };
}

/** Twelve faces, one per side of the dodecahedron, in rolling order. */
export const CAROUSEL_FACES: readonly CarouselFace[] = [
  pairFace("btc", "eth"),
  watchFace("w_gold_yen", "rise"),
  pairFace("btc", "spy"),
  pairFace("eth", "sol"),
  watchFace("w_oil_usd", "rise"),
  pairFace("eurusd", "gbpusd"),
  pairFace("nvda", "qqq"),
  watchFace("w_fx_dollar_bid", "rise"),
  pairFace("gld", "usdjpy"),
  pairFace("uso", "usdcad"),
  watchFace("w_eth_btc_join", "watch"),
  pairFace("vix", "spy"),
];

export const CAROUSEL_SOURCE_NOTE =
  "Faces come from Harbinger's public watch catalog (/v1/agency pairs and /v1/watches). They show watch definitions, not live prices. Not investment advice.";
