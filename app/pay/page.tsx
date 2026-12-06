import type { Metadata } from "next";
import { WATCH_BOOK } from "@/lib/agency";
import { PAY_TO } from "@/lib/grant";
import { PayPicker } from "./pay-picker";

export const metadata: Metadata = {
  title: "Pay for the join",
  description: "Pick a Harbinger watch, see what it costs, and pay with USDC on Base. No account.",
  alternates: { canonical: "https://www.x403-harbinger.com/pay" },
};

export default async function PayPage({ searchParams }: { searchParams: Promise<{ service?: string; watch?: string }> }) {
  const sp = await searchParams;
  const rows = WATCH_BOOK.map((w) => ({
    id: w.id,
    name: w.name,
    thesis: w.thesis,
    priceUsdc: w.priceUsdc,
    windowMinutes: w.windowMinutes,
    billing: w.billing,
    hot: !!w.hot,
  })).sort((a, b) => Number(b.hot) - Number(a.hot) || a.name.localeCompare(b.name));
  return (
    <main className="main">
      <p className="tape">pay · USDC on Base · no account</p>
      <h1 className="display">Pay for the join</h1>
      <p className="muted">
        Pick the move you want to hear about first. You pay only for pings that actually fire. Not investment advice.
      </p>
      <PayPicker rows={rows} payTo={PAY_TO} initial={sp.watch ?? sp.service ?? ""} />
      <p className="muted" style={{ marginTop: 24 }}>
        Looking for data tools instead (gas price, token price, CSV clean-up and more)? Use the{" "}
        <a href="https://grokzilla.shop/pay">Grokzilla checkout</a>.
      </p>
    </main>
  );
}
