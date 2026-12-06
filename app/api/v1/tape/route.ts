import { H, MEDIA, PROTOCOL, corsHeaders } from "@/lib/protocol";
import { performDesk, tapeBody } from "@/lib/desk-run";

export const dynamic = "force-dynamic";

/** CDN: fresh 60 s, then serve stale up to 10 min while one request revalidates. Browsers: 15 s. */
const TAPE_CACHE = "public, max-age=15, s-maxage=60, stale-while-revalidate=600";
export const maxDuration = 30;

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function GET() {
  const snap = await performDesk(false);
  return new Response(JSON.stringify(tapeBody(snap), null, 2), {
    headers: {
      "content-type": MEDIA,
      [H.version]: PROTOCOL,
      [H.crawl]: "1",
      ...corsHeaders(),
      "cache-control": TAPE_CACHE,
      "cdn-cache-control": "public, s-maxage=60, stale-while-revalidate=600",
    },
  });
}

export async function POST() {
  const snap = await performDesk(true);
  return new Response(JSON.stringify(tapeBody(snap), null, 2), {
    headers: {
      "content-type": MEDIA,
      [H.version]: PROTOCOL,
      [H.crawl]: "1",
      ...corsHeaders(),
      "cache-control": "no-store",
    },
  });
}
