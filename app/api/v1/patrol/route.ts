import { H, MEDIA, PROTOCOL, corsHeaders, gateGrant, gateSelfTest } from "@/lib/protocol";
import { runPatrol } from "@/lib/patrol";
import { labelSelfTest, testAuth, testDenyResponse } from "@/lib/test-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function POST(request: Request) {
  const test = await testAuth(request);
  if (test.kind === "deny") return testDenyResponse(test);
  if (test.kind === "ok") {
    return labelSelfTest(await patrolInner(request, test.grantKey));
  }
  return patrolInner(request);
}

async function patrolInner(request: Request, selfTestKey?: string) {
  // Patrol sweeps the whole book; it keeps its documented default watch for pricing,
  // but the tx grant is still bound to that watch and consumes one use.
  const watchId = request.headers.get(H.watch) ?? "w_btc_10_1h";
  const gate =
    selfTestKey !== undefined
      ? gateSelfTest(selfTestKey, watchId)
      : await gateGrant(request.headers.get(H.grant), watchId, {
          consume: true,
          route: new URL(request.url).pathname,
        });
  if (!gate.ok) return gate.response;
  const snap = await runPatrol(true, selfTestKey !== undefined);
  return new Response(
    JSON.stringify(
      {
        protocol: PROTOCOL,
        fired: snap.firedCount,
        live: snap.liveCount,
        ranAt: snap.ranAt,
        note: snap.note,
        notables: snap.notables,
        pairs: snap.pairs,
        tape: snap.tape,
        watches: snap.watches.map((w) => ({
          id: w.id,
          name: w.name,
          fired: w.fired,
          score: w.score,
          event: w.event,
          legs: w.legs,
        })),
      },
      null,
      2,
    ),
    {
      headers: {
        "content-type": MEDIA,
        [H.version]: PROTOCOL,
        [H.receipt]: `patrol.${Date.now()}`,
        ...corsHeaders(),
        "cache-control": "no-store",
      },
    },
  );
}
