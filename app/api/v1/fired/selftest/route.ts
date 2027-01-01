import { notFound } from "next/navigation";
import { firedSelfTestAvailable, handleFiredSelfTest } from "@/lib/notify-run";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!firedSelfTestAvailable()) notFound();
  return handleFiredSelfTest(request);
}

export const GET = POST;
export const HEAD = POST;
export const PUT = POST;
export const PATCH = POST;
export const DELETE = POST;
export const OPTIONS = POST;
