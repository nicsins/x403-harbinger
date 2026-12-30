/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { HEADERS, HP2_MAX_SKEW_MS, NETWORK, USDC_BASE } from "../constants.js";

/** Mirror production grant advert shape (lib/grant.ts grantAdvert) for sandbox discovery and 403 challenges. */
export function sandboxGrantAdvert(payTo: string) {
  const signerNote =
    "the payer: `from` of the USDC Transfer to payTo that meets the price (not tx.from). EOA, ERC-1271 and ERC-6492 signatures accepted";
  return {
    scheme: "hp2",
    schemes: ["hp2.1", "hp2"],
    preferred: "hp2.1",
    document: "X403-HP-2",
    form: "hp2.<BaseTxHash>.<unixSeconds>.<eip191Signature>",
    header: HEADERS.grant,
    signature: {
      type: "EIP-191 personal_sign",
      signer: signerNote,
      message:
        "X403-HP-2 grant\\ntx: <txHash lowercase>\\nroute: <request path, e.g. /v1/stream>\\nts: <unixSeconds>",
      maxSkewSeconds: HP2_MAX_SKEW_MS / 1000,
      singleUse: "each signed header is accepted once",
    },
    hp21: {
      scheme: "hp2.1",
      form: "hp2.1.<BaseTxHash>.<unixSeconds>.<eip191Signature>",
      signature: {
        type: "EIP-191 personal_sign",
        signer: signerNote,
        message:
          "X403-HP-2.1 grant\\ntx: <txHash lowercase>\\nroute: <request path, e.g. /v1/stream>\\nwatch: <X-Harbinger-Watch>\\nts: <unixSeconds>",
        maxSkewSeconds: HP2_MAX_SKEW_MS / 1000,
        singleUse: "each signed header is accepted once",
      },
    },
    transition: {
      hp2: {
        note: "hp2 signatures omit the watch id; servers bind on first redemption. Prefer grant.preferred (hp2.1) for new clients.",
      },
    },
    network: NETWORK,
    asset: "USDC",
    payTo,
    usdc: USDC_BASE,
    binding: "first-watch",
    billing: "per-ping: each fired ping consumes one paid use",
  };
}