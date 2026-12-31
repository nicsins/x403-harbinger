import { describe, it } from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import React, { createElement } from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { runProbeValidation } from "../lib/validate-engine";
import { setDnsLookupForTests, SsrfError, REQUEST_DEADLINE_MS, type PinnedTransportFn } from "../lib/validate-ssrf";
import { POST } from "../app/api/validate/route";
import { PartialReportNotice } from "../app/validate/sandbox";

const resolver = async () => [{ address: "93.184.216.34", family: 4 as const }];
const ok: PinnedTransportFn = async () => ({ status: 404, headers: {}, body: Buffer.from("") });
const hang: PinnedTransportFn = async () => new Promise(() => {});

async function withKeepAlive<T>(fn: () => Promise<T>): Promise<T> {
  const keep = setInterval(() => {}, 1000);
  try {
    return await fn();
  } finally {
    clearInterval(keep);
  }
}

describe("R3 partial reports and response margin", () => {
  it("R3-1: marks deadline-cut engine reports as partial and leaves completed reports unmarked", async () => {
    await withKeepAlive(async () => {
      const complete = await runProbeValidation("https://complete.example/", { resolver, transport: ok });
      assert.equal(complete.partialReason, null);

      const cut = await runProbeValidation("https://slow.example/", { resolver, transport: hang, deadlineMs: 100 });
      assert.equal(cut.partialReason, "run_deadline");
      assert.ok(cut.report.checks.some((c) => c.reasonCode === "deadline_exceeded"));

      const failing: PinnedTransportFn = async () => { throw new SsrfError("timeout", "Outbound request timed out."); };
      const unreachable = await runProbeValidation("https://failing.example/", { resolver, transport: failing });
      assert.equal(unreachable.partialReason, "target_unreachable");
    });
  });

  it("R3-1: renders a visible incomplete notice only for partial reports", () => {
    const g = globalThis as unknown as { React?: typeof React };
    const previousReact = g.React;
    g.React = React;
    try {
      const notice = "Incomplete: the target was too slow, some checks did not run";
      const html = renderToStaticMarkup(createElement(PartialReportNotice, { partial: true }));
      assert.ok(html.includes(notice));
      assert.ok(html.includes('role="status"'));
      assert.equal(renderToStaticMarkup(createElement(PartialReportNotice, { partial: false })), "");
      const source = readFileSync(new URL("../app/validate/sandbox.tsx", import.meta.url), "utf8");
      assert.ok(source.includes("<PartialReportNotice partial={result.meta.partial} />"));
    } finally {
      if (previousReact === undefined) delete g.React;
      else g.React = previousReact;
    }
  });

  it("R3-2: ends the inner run 250 ms before the outer request deadline", async () => {
    await withKeepAlive(async () => {
      const realSetTimeout = globalThis.setTimeout;
      const delays: number[] = [];
      globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        if (typeof ms === "number") delays.push(ms);
        return realSetTimeout(fn, ms, ...args);
      }) as unknown as typeof setTimeout;
      try {
        const outer = Date.now() + 900;
        const cut = await runProbeValidation("https://slow.example/", { resolver, transport: hang, requestDeadlineAt: outer });
        const ended = Date.now();
        assert.equal(cut.partialReason, "run_deadline");
        assert.ok(ended <= outer - 150, "inner run ended " + (outer - ended) + " ms before the outer deadline");
        assert.ok(ended >= outer - 300, "inner run ended too early");
        assert.ok(delays.some((ms) => ms > 500 && ms <= 650), "session timer: " + JSON.stringify(delays));

        delays.length = 0;
        await runProbeValidation("https://complete.example/", { resolver, transport: ok, requestDeadlineAt: Date.now() + 20_000 });
        assert.ok(delays.some((ms) => ms > 11_900 && ms <= 12_000), "12 s run cap: " + JSON.stringify(delays));
      } finally {
        globalThis.setTimeout = realSetTimeout;
      }
    });
  });

  it("R3-1/R3-2: route returns meta.partial for a cut-short probe and completes before the outer deadline", async () => {
    await withKeepAlive(async () => {
      const env = process.env as Record<string, string | undefined>;
      const keys = ["NODE_ENV", "VERCEL", "VERCEL_ENV", "VALIDATE_PROBE_ENABLED", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN"];
      const saved = Object.fromEntries(keys.map((k) => [k, env[k]]));
      const realNow = Date.now;
      const patched = https as unknown as { request: typeof https.request };
      const origRequest = https.request;
      let offset = 0;
      let mode: "ok" | "hang" = "ok";
      let ip = 30;
      try {
        for (const k of keys) delete env[k];
        env.NODE_ENV = "development";
        env.VALIDATE_PROBE_ENABLED = "1";
        setDnsLookupForTests(resolver);
        Date.now = () => realNow() + offset;
        patched.request = ((options: https.RequestOptions, cb: (res: unknown) => void) => {
          const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
          req.destroy = () => {};
          const signal = options.signal as AbortSignal | undefined;
          req.end = () => {
            if (mode === "ok") {
              setImmediate(() => {
                const res = Readable.from([Buffer.from("")]) as Readable & { statusCode: number; headers: Record<string, string> };
                res.statusCode = 404;
                res.headers = {};
                cb(res);
              });
            } else {
              const abort = () => req.emit("error", new Error("aborted"));
              if (signal?.aborted) setImmediate(abort);
              else signal?.addEventListener("abort", abort, { once: true });
            }
          };
          return req;
        }) as unknown as typeof https.request;

        const send = async (advanceMs: number) => {
          offset = 0;
          let controller!: ReadableStreamDefaultController<Uint8Array>;
          const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
          const req = new NextRequest("http://localhost:3000/api/validate", {
            method: "POST",
            headers: { "content-type": "application/json", "x-vercel-forwarded-for": "198.51.100." + ip++ },
            body: stream,
            duplex: "half",
          } as ConstructorParameters<typeof NextRequest>[1]);
          const pending = POST(req);
          await new Promise((r) => setTimeout(r, 10));
          const started = realNow() - 10;
          offset = advanceMs;
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ mode: "probe", url: "https://route.example/" })));
          controller.close();
          const res = await pending;
          return { status: res.status, json: await res.json(), elapsed: Date.now() - started };
        };

        const complete = await send(0);
        assert.equal(complete.status, 200);
        assert.equal(complete.json.ok, true);
        assert.equal(complete.json.meta.partial, false);
        assert.equal(complete.json.meta.partialReason, undefined);

        mode = "hang";
        const cut = await send(REQUEST_DEADLINE_MS - 1_200);
        assert.equal(cut.status, 200);
        assert.equal(cut.json.ok, true);
        assert.equal(cut.json.meta.partial, true);
        assert.equal(cut.json.meta.partialReason, "run_deadline");
        assert.ok(cut.json.report.checks.length > 0);
        assert.ok(cut.elapsed <= REQUEST_DEADLINE_MS - 150, "response returned at " + cut.elapsed + " ms");
      } finally {
        Date.now = realNow;
        patched.request = origRequest;
        setDnsLookupForTests(null);
        for (const k of keys) {
          if (saved[k] === undefined) delete env[k];
          else env[k] = saved[k];
        }
      }
    });
  });
});
