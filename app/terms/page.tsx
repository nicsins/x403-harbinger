import type { Metadata } from "next";
import Link from "next/link";
import { social } from "@/lib/seo";

export const metadata: Metadata = social("/terms", {
  title: "Terms",
  description: "Plain-language terms for using Harbinger: the free tape, paid watches in USDC on Base, and the API.",
});

export default function TermsPage() {
  return (
    <main className="main">
      <section>
        <p className="tape">terms · last updated December 6, 2026</p>
        <h1 className="display">Terms of use</h1>
        <p className="muted">
          Harbinger is run by nicsins, a sole proprietorship in Minneapolis, Minnesota. By using this site or its API you
          agree to these terms. Questions: <a href="mailto:nicsins@gmail.com">nicsins@gmail.com</a>.
        </p>
      </section>
      <article className="panel">
        <h2>What Harbinger is</h2>
        <p className="muted">
          A notification service. The tape (last prints) is free. A paid watch sends one ping when the named moves line up
          inside the watch window. Prices are shown on <Link href="/pay">/pay</Link> and in <span className="mono">/v1/watches</span>.
        </p>
      </article>
      <article className="panel">
        <h2>Not investment advice</h2>
        <p className="muted">
          Pings, prints, correlation scores and briefs are information, not advice or a recommendation to trade. Correlation is
          an estimate. Market data comes from third-party providers and can be late, missing or wrong. You make your own
          decisions and carry your own risk.
        </p>
      </article>
      <article className="panel">
        <h2>Payments</h2>
        <p className="muted">
          Payments are USDC on Base sent from your own wallet to the address shown on <Link href="/pay">/pay</Link>. Check the full
          address before you approve. On-chain payments cannot be reversed by us. A payment buys access for the watch it names,
          as described in the <Link href="/spec">spec</Link>: if the window ends with no move, the access is not used up. If
          something went wrong with a payment, email us with the transaction hash.
        </p>
      </article>
      <article className="panel">
        <h2>Fair use</h2>
        <p className="muted">
          Don&apos;t attack, overload or try to get around the 403 grant check, and don&apos;t resell access codes. We may rate-limit or
          block traffic that harms the service.
        </p>
      </article>
      <article className="panel">
        <h2>No warranty</h2>
        <p className="muted">
          The service is provided as is. We work to keep it running but do not promise it will be available, on time or
          error-free. To the extent the law allows, our liability is limited to the amount you paid for the watch in question.
        </p>
      </article>
      <article className="panel">
        <h2>Changes</h2>
        <p className="muted">We may update these terms. The date at the top shows the latest version. See also our <Link href="/privacy">privacy notice</Link>.</p>
      </article>
    </main>
  );
}
