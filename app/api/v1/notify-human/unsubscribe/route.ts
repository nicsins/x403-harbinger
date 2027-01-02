import { handleUnsubscribe } from "@/lib/notify-human";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  return handleUnsubscribe(request);
}

/** RFC 8058 one-click unsubscribe. */
export async function POST(request: Request) {
  return handleUnsubscribe(request);
}

