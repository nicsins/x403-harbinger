import type { Metadata } from "next";
import { social } from "@/lib/seo";
import { allowDemoGrant } from "@/lib/grant";
import { CrawlerHandshake } from "./handshake";

export const metadata: Metadata = social("/crawlers", {
  title: "Crawlers",
  description: "Run the Harbinger 403 handshake: discovery, the free tape, and the grant-required stream.",
});

export default function CrawlersPage() {
  return <CrawlerHandshake demo={allowDemoGrant()} />;
}
