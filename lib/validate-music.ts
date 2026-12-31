import { existsSync } from "node:fs";
import path from "node:path";

/** Default slot for the background loop. Not committed until Nic picks a cleared crew track. */
export const DEFAULT_VALIDATE_MUSIC_PATH = "/audio/validate-loop.mp3";

/**
 * Server-only. Resolve the /validate background-music source.
 * - NEXT_PUBLIC_VALIDATE_MUSIC_SRC, when set, wins: a site-relative path or https URL enables the
 *   toggle; "off", "none", "0" or "false" hides it.
 * - Otherwise the toggle is shown only if public/audio/validate-loop.mp3 exists.
 * Returns null when there is no track, so the speaker toggle is not rendered.
 */
export function resolveValidateMusicSrc(
  env: Record<string, string | undefined> = process.env,
  publicDir: string = path.join(process.cwd(), "public"),
  exists: (p: string) => boolean = existsSync,
): string | null {
  const raw = env.NEXT_PUBLIC_VALIDATE_MUSIC_SRC?.trim();
  if (raw) {
    if (/^(off|none|0|false)$/i.test(raw)) return null;
    if (raw.startsWith("/") && !raw.startsWith("//")) return raw;
    if (/^https:\/\//i.test(raw)) return raw;
    return null;
  }
  const file = path.join(publicDir, DEFAULT_VALIDATE_MUSIC_PATH.replace(/^\//, ""));
  return exists(file) ? DEFAULT_VALIDATE_MUSIC_PATH : null;
}
