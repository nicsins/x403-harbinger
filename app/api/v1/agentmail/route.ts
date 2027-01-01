import { H, MEDIA, PROTOCOL, corsHeaders, paidAgentmailLive, paidNotifyPausedResponse, findWatch, grantDeniedResponse, mintReceipt, watchById } from "@/lib/protocol";
import { checkGrant, checkSelfTestGrant } from "@/lib/grant";
import { labelSelfTest, testAuth, testDenyResponse } from "@/lib/test-auth";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function GET() {
  return Response.json(
    { protocol: PROTOCOL, rail: "agentmail", live: false, inboxId: "harbinger@agentmail.local" },
    {
      headers: {
        [H.version]: PROTOCOL,
        [H.delivery]: "agentmail",
        ...corsHeaders(),
        "cache-control": "no-store",
      },
    },
  );
}

export async function POST(request: Request) {
  const test = await testAuth(request);
  if (test.kind === "deny") return testDenyResponse(test);
  if (test.kind === "ok") {
    const headers = new Headers(request.headers);
    headers.delete("X-Harbinger-Grant");
    headers.delete("authorization");
    const body = await request.text();
    return labelSelfTest(await agentmailInner(new Request(request.url, { method: "POST", headers, body }), test.grantKey));
  }
  return agentmailInner(request);
}

async function agentmailInner(request: Request, selfTestKey?: string) {
  const grant = request.headers.get(H.grant);
  let body: Record<string, unknown> = {};
  try { body = (await request.json()) as Record<string, unknown>; } catch { body = {}; }
  const action = typeof body.action === "string" ? body.action : "";

  if (action === "connect") {
    return Response.json({
      ok: false, live: false, inboxId: "harbinger@agentmail.local",
      note: "Local rail is live. Paste a real AgentMail key on a private edge to provision harbinger@agentmail.to.",
    });
  }
  if (action === "inject") {
    const eightK = Boolean(body.eightK);
    const subject = typeof body.subject === "string" ? body.subject : eightK ? "Form 8-K current report" : "Agent ping";
    return Response.json({
      protocol: PROTOCOL,
      mapped: { event: eightK ? "mail.received.8k" : "mail.received", label: subject },
    });
  }
  if (action === "send") {
    // AgentMail send stays paused. Stream and hooks use the real-move path.
    if (!paidAgentmailLive()) return paidNotifyPausedResponse("agentmail");
    const watchIdRaw = typeof body.watchId === "string" ? body.watchId : null;
    const found = findWatch(watchIdRaw);
    const check =
      selfTestKey !== undefined
        ? checkSelfTestGrant(selfTestKey, watchIdRaw, found)
        : await checkGrant(grant, watchIdRaw, found, { consume: true, route: new URL(request.url).pathname });
    if (!check.ok) {
      if (check.status !== 403) return grantDeniedResponse(check, found ?? watchById(null), watchIdRaw);
      return Response.json(
        { ok: false, forbidden: check.reason },
        { status: 403, headers: { ...corsHeaders(), "cache-control": "no-store" } },
      );
    }
    const watch = found!;
    const txRef = check.kind === "tx" ? check.txHash : null;
    const receipt = mintReceipt(watch.id, txRef);
    const event = watch.conditions.map((c) => c.event).join("+");
    return Response.json(
      { protocol: PROTOCOL, delivery: "agentmail", ping: { watchId: watch.id, receipt, event } },
      { headers: { ...corsHeaders(), "cache-control": "no-store" } },
    );
  }
  return Response.json(
    { protocol: PROTOCOL, error: "unknown action" },
    { status: 400, headers: { "content-type": MEDIA, ...corsHeaders(), "cache-control": "no-store" } },
  );
}
