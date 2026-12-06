import type { Metadata } from "next";
import { allowDemoGrant } from "@/lib/grant";
import { CrawlerHandshake } from "./handshake";

export const metadata: Metadata = {
  title: "Crawlers",
  description: "Run the Harbinger 403 handshake: discovery, the free tape, and the grant-required stream.",
  alternates: { canonical: "https://www.x403-harbinger.com/crawlers" },
};

export default function CrawlersPage() {
  return <CrawlerHandshake demo={allowDemoGrant()} />;
}
