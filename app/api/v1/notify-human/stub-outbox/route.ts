import { handleStubOutbox } from "@/lib/notify-human";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  return handleStubOutbox(request);
}

