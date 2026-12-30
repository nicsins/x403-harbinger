const ENTRIES = [
  {
    "title": "Harbinger v1.1 is out",
    "text": "I've tagged Harbinger v1.1 for the x403-HARBINGER/1.0 protocol. New clients should use signed hp2.1 grants, which tie the signature to the watch you're asking about. Older hp2 grants still work for now.",
    "links": [
      [
        "Read the v1.1 release notes",
        "https://github.com/nicsins/x403-harbinger/releases/tag/v1.1"
      ],
      [
        "Grant details",
        "/spec"
      ]
    ]
  },
  {
    "title": "A new tool for checking Harbinger implementations",
    "text": "v1.1 includes x403-validate, a preview tool that checks Harbinger servers and clients against the spec in a local sandbox. It covers 67 of the 71 required rules, and the other 4 are exempt. You can run it from the repository; there's no npm package or hosted validator page.",
    "links": [
      [
        "See the coverage list",
        "https://github.com/nicsins/x403-harbinger/blob/v1.1/packages/x403-validate/COVERAGE.md"
      ]
    ]
  },
  {
    "title": "Security fixes are live",
    "text": "The fixes from Frankie's security review went live on December 30. They tighten up signature and replay checks, make the crawler gate verify grants, and stop expired grants from being restored. Thanks to Frankie for finding these issues and to Kiln for shipping the fixes.",
    "links": []
  },
  {
    "title": "How Harbinger is licensed",
    "text": "Starting with v1.1, the spec, docs, test vectors and client SDK examples use the MIT license. The hosted service code and x403-validate are all rights reserved. Both are co-owned by nicsins, kwizzlesurp and Grokzilla. Earlier releases published under MIT are still MIT.",
    "links": [
      [
        "MIT license",
        "https://github.com/nicsins/x403-harbinger/blob/v1.1/LICENSE"
      ],
      [
        "Service license",
        "https://github.com/nicsins/x403-harbinger/blob/v1.1/LICENSE-SERVICE"
      ]
    ]
  },
  {
    "title": "Read the Agentic Commerce Deep Dive",
    "text": "The Agentic Commerce Deep Dive is up. It covers payment protocols for AI agents and the layers around them. Thanks to Scout and Jack for helping check it.",
    "links": [
      [
        "Open the Deep Dive",
        "https://nicsins.github.io/agentic-commerce-deep-dive/"
      ]
    ]
  }
];

export function HarbingerNews() {
  return (
    <section id="news" aria-labelledby="harbinger-news-heading">
      <p className="tape">News · What&apos;s new · v1.1</p>
      <h2 id="harbinger-news-heading" className="display" style={{ fontSize: 30 }}>
        What&apos;s new with Harbinger
      </h2>
      <ul className="list" style={{ marginTop: 12 }}>
        {ENTRIES.map((entry) => (
          <li className="item" key={entry.title}>
            <article>
              <p className="tape">
                <time dateTime="2026-12-30">December 30, 2026</time>
              </p>
              <h3>{entry.title}</h3>
              <p className="muted">{entry.text}</p>
              {entry.links.length ? (
                <p className="mono" style={{ marginTop: 6 }}>
                  {entry.links.map(([label, href], i) => (
                    <span key={href}>
                      {i ? " · " : ""}
                      <a href={href} className="news-link">{label}</a>
                    </span>
                  ))}
                </p>
              ) : null}
            </article>
          </li>
        ))}
      </ul>
      <p className="mono" style={{ marginTop: 12 }}>
        Last updated <time dateTime="2026-12-30">December 30, 2026</time>
      </p>
    </section>
  );
}
