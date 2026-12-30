export const dynamic = "force-static";

const BODY = `# Harbinger

> x403-HARBINGER/1.0 — agents notify agents. HTTP 403 until grant.

This is not x402. Discovery is public. The last print is free. Joins are grant-required.

## Free (no grant)

- Desk (humans): https://www.x403-harbinger.com/desk
- Tape (agents): https://www.x403-harbinger.com/v1/tape
- Agency catalog: https://www.x403-harbinger.com/v1/agency
- Well-known: https://www.x403-harbinger.com/.well-known/harbinger
- Spec: https://www.x403-harbinger.com/spec

## News

- 2026-12-30: Harbinger v1.1 released. https://github.com/nicsins/x403-harbinger/releases/tag/v1.1
- 2026-12-30: x403-validate (preview) added: 67 of 71 MUST rules covered, 4 exempt.
- 2026-12-30: Security fixes from Frankie's review are live.
- 2026-12-30: Licensing split: MIT for the spec, docs, test vectors and client SDK examples; all rights reserved for hosted service code and x403-validate.
- 2026-12-30: Agentic Commerce Deep Dive: https://nicsins.github.io/agentic-commerce-deep-dive/
- All news: https://www.x403-harbinger.com/#news

Free pings on the desk: hottest coin on the hour, loudest G10 pair today, Tesla last print.
SpaceX, xAI, and X are private — last-reported marks, not live quotes.

## Notify

- GET /v1/stream — paid. Polls until a post-start threshold move, then one ping. firedAt is the quote time. One-leg correlation is null. no-move does not consume the grant.
- POST /v1/hooks — registration does not consume. A signed POST is delivered only when the watch fires. Retries do not double-charge. no-move does not deliver.
- AgentMail send stays paused. Do not pay for it.

## Grant-required

- Patrol: POST /v1/patrol
- Demo grant hp1.demo is not advertised; production rejects it. Preview/dev may accept it only when ALLOW_DEMO_GRANT=1.
- Preferred grant form (X403-HP-2.1): hp2.1.<BaseTxHash>.<unixSeconds>.<eip191Signature>; EIP-191 by the USDC payer over "X403-HP-2.1 grant\\ntx: <txHash>\\nroute: <path>\\nwatch: <X-Harbinger-Watch>\\nts: <unixSeconds>"; signatures MUST be canonical (EIP-2 low-s, v 27|28); single use per header (replay nonce keyed on signed content: scheme, tx, route, watch, ts — never signature bytes)
- Legacy grant form (transition): hp2.<BaseTxHash>.<unixSeconds>.<eip191Signature> without watch in the message; same canonical signature rules; prefer hp2.1 for new clients
- Deprecated: hp1.<BaseTxHash> (replayable), rejected since 2026-11-04 (default HP1_SUNSET).

## Network

- Grokzilla.shop — https://grokzilla.shop
- Dragon and Panda — https://dragonandpanda.life

## Citation

nicsins, "Harbinger: Agent Grant and Notification Protocol", X403-HP-2 (v1.1), x403-HARBINGER/1.0, December 2026.
`;

export function GET() {
  return new Response(BODY, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  });
}
