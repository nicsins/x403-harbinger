#!/usr/bin/env node
/**
 * Best-effort Vercel preview URL for the current PR from the bot comment.
 * Falls back to empty string (caller should use localhost).
 */
import { readFileSync } from "node:fs";

const eventPath = process.env.GITHUB_EVENT_PATH;
const repo = process.env.GITHUB_REPOSITORY;
const token = process.env.GITHUB_TOKEN;
const prNumber = process.env.GITHUB_EVENT_NUMBER || (eventPath ? JSON.parse(readFileSync(eventPath, "utf8")).pull_request?.number : null);

if (!prNumber || !repo || !token) {
  console.log("");
  process.exit(0);
}

const [owner, name] = repo.split("/");
const res = await fetch(`https://api.github.com/repos/${owner}/${name}/issues/${prNumber}/comments`, {
  headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
});
if (!res.ok) {
  console.log("");
  process.exit(0);
}
const comments = await res.json();
for (const c of comments) {
  if (c.user?.login !== "vercel[bot]") continue;
  const m = c.body?.match(/\[Preview\]\((https:\/\/[^)]+vercel\.app)\)/);
  if (m) {
    console.log(m[1]);
    process.exit(0);
  }
}
console.log("");