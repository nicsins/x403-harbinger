"use client";

import { DodecaCarousel } from "./dodeca-carousel";
import type { CarouselFace } from "@/lib/carousel-faces";

// The carousel is plain CSS 3D plus a small quaternion helper, so it ships with the page:
// the server HTML then contains the faces directly (no streamed placeholder swap), which
// keeps layout stable and the content visible without waiting on a second chunk.
export function DodecaCarouselLazy(props: { faces: readonly CarouselFace[]; note: string }) {
  return (
    <div className="dodeca-slot">
      <DodecaCarousel {...props} />
    </div>
  );
}
