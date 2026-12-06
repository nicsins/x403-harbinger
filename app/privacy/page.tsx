import type { Metadata } from "next";
import Link from "next/link";
import { social } from "@/lib/seo";

export const metadata: Metadata = social("/privacy", {
  title: "Privacy",
  description: "What Harbinger stores when you use the site or pay for a watch, and what it doesn't.",
});

export default function PrivacyPage() {
  return (
    <main className="main">
      <section>
        <p className="tape">privacy · last updated December 6, 2026</p>
        <h1 className="display">Privacy notice</h1>
        <p className="muted">
          Harbinger is run by nicsins (Minneapolis, Minnesota). Contact: <a href="mailto:hello@nicsins.com">hello@nicsins.com</a>.
          No account is needed and we do not sell personal data.
        </p>
      </section>
      <article className="panel">
        <h2>What we store</h2>
        <ul className="list">
          <li className="item">For a paid watch: the transaction hash, the amount, the watch id and how many pings it has used. The paying wallet is read from the public blockchain to check the payment and the signed access code.</li>
          <li className="item">If you register a webhook: the callback URL you give us, so we can deliver the ping.</li>
          <li className="item">Basic request logs kept by our hosting provider (Vercel), such as IP address, user agent and time, for security and debugging.</li>
        </ul>
      </article>
      <article className="panel">
        <h2>On your device</h2>
        <p className="muted">
          The site keeps a small visit counter in your browser&apos;s local storage. It never leaves your device. We do not set
          advertising cookies. Some pages embed live news video from YouTube (privacy-enhanced mode); YouTube&apos;s own policy applies
          to those players.
        </p>
      </article>
      <article className="panel">
        <h2>Sharing</h2>
        <p className="muted">
          We share data only with the providers that run the service (hosting, database, blockchain RPC) or when the law requires
          it. To ask what we hold about a wallet or callback URL, or to have it removed where possible, email us. On-chain records
          can&apos;t be removed by anyone.
        </p>
      </article>
      <p className="muted">See also the <Link href="/terms">terms of use</Link>.</p>
    </main>
  );
}
