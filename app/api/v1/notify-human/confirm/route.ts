import { handleConfirm } from "@/lib/notify-human";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  return handleConfirm(request);
}

export async function POST(request: Request) {
  return handleConfirm(request);
}

