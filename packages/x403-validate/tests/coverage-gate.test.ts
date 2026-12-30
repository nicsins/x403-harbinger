import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checksV11 } from "../src/checks/v1.1/index.ts";

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const statements = JSON.parse(
  readFileSync(join(pkgRoot, "src/coverage/statements-v1.1.json"), "utf8"),
).statements as Array<{
  id: string;
  level: string;
  exemption?: string;
}>;

test("every MUST/MUST NOT has a check or documented exemption", () => {
  const covered = new Set<string>();
  for (const c of checksV11) {
    for (const id of c.covers ?? []) covered.add(id);
  }
  const gaps: string[] = [];
  for (const s of statements) {
    if (s.level !== "MUST" && s.level !== "MUST NOT") continue;
    if (s.exemption) continue;
    if (!covered.has(s.id)) gaps.push(s.id);
  }
  assert.equal(gaps.length, 0, `SPEC MUST statements without checks:\n${gaps.join("\n")}`);
});