export const LIVE_CRUMB_CAP = 500;

type Crumb = {
  id: string;
  origin: string;
  kind: string;
  title: string;
  body: string;
  url: string | null;
  createdAt: string;
};

const live: Crumb[] = [];

export function contextLiveStoreForTests(): { count: () => number } {
  return { count: () => live.length };
}

export function appendContextCrumb(crumb: Crumb): void {
  live.unshift(crumb);
  while (live.length > LIVE_CRUMB_CAP) live.pop();
}

export function getLiveCrumbs(): readonly Crumb[] {
  return live;
}

export type ContextCrumb = Crumb;