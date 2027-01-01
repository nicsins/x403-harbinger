import { handleNotify, notFoundResponse, notifyHumanAvailable, paymentRequirements } from "@/lib/notify-human";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  return handleNotify(request);
}

/** Free discovery: describes the endpoint and shows the x402 payment requirements. Charges nothing. */
export async function GET(request: Request) {
  if (!notifyHumanAvailable()) return notFoundResponse();
  const u = new URL(request.url);
  const origin = `${request.headers.get("x-forwarded-proto") ?? u.protocol.replace(":", "")}://${request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? u.host}`;
  const body = {
    service: "notify-human",
    method: "POST",
    path: "/v1/notify-human",
    optIn: "POST /v1/notify-human/recipients {\"email\": ...}; the recipient must confirm by email before any alert is delivered.",
    unsubscribe: "GET/POST /v1/notify-human/unsubscribe?token=... (link in every alert)",
    body: { recipient: "string", title: "string?", message: "string", severity: "info|warning|critical", key: "string?", occurrence: "string?", kind: "alert|resolved", agent: "string?" },
    payment: paymentRequirements(`${origin}/v1/notify-human`),
  };
  return new Response(JSON.stringify(body, null, 2), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: { allow: "GET, POST, OPTIONS", "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, payment-signature, x-payment", "access-control-expose-headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE" } });
}
