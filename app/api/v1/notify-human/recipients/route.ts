import { handleSubscribe } from "@/lib/notify-human";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  return handleSubscribe(request);
}

