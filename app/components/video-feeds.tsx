const CREW_VIDEOS = [
  {
    id: "my-zilla",
    title: "My Zilla · Grokzilla Mashup",
    note: "A Dragon & Panda music video with a custom Suno mashup.",
    youtubeId: "9QNPrZ66YDo",
    portrait: false,
  },
  {
    id: "ep02",
    title: "Dragon & Panda News · Ep. 02",
    note: "MERS-CoV update and a look at paying an AI agent with x402.",
    youtubeId: "cQutOiEV63Q",
    portrait: true,
  },
  {
    id: "ep01",
    title: "Dragon & Panda News · Ep. 01 Evening News Desk",
    note: "How AI agents can buy verified government data with pay-per-call or a Monthly Pass.",
    youtubeId: "Dc3q8lqw2RE",
    portrait: true,
  },
];

type Feed = { id: string; title: string; channel: string; note: string };

export function VideoFeeds({ feeds }: { feeds: readonly Feed[] }) {
  return (
    <div className="grid-3 cols-2" style={{ marginTop: 12 }}>
      {feeds.map((v) => (
        <article className="panel" key={v.id}>
          <p className="tape">{v.title}</p>
          <p className="muted">{v.note}</p>
          <div className="video">
            <iframe
              title={v.title}
              src={`https://www.youtube-nocookie.com/embed/live_stream?channel=${v.channel}`}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
              loading="lazy"
              referrerPolicy="strict-origin-when-cross-origin"
            />
          </div>
          <p className="mono" style={{ marginTop: 8 }}>
            <a href={`https://www.youtube.com/channel/${v.channel}`} rel="noopener noreferrer" target="_blank">
              Open on YouTube
            </a>
          </p>
        </article>
      ))}
      {CREW_VIDEOS.map((v) => (
        <article className="panel" key={v.id}>
          <p className="tape">{v.title}</p>
          <p className="muted">{v.note}</p>
          <div className={v.portrait ? "video video-portrait" : "video"}>
            <iframe
              title={v.title}
              src={`https://www.youtube-nocookie.com/embed/${v.youtubeId}?controls=1&playsinline=1&rel=0`}
              allow="accelerometer; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
              loading="lazy"
              referrerPolicy="strict-origin-when-cross-origin"
            />
          </div>
          <p className="mono" style={{ marginTop: 8 }}>
            <a
              href={`https://www.youtube.com/watch?v=${v.youtubeId}`}
              aria-label={`Open ${v.title} on YouTube`}
              rel="noopener noreferrer"
              target="_blank"
            >
              Open on YouTube
            </a>
          </p>
        </article>
      ))}
    </div>
  );
}
