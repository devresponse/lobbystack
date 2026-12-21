import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// How many call summaries and how many readings of a survey's answers each
// copy of the worker runs at once, AI_CALL_SUMMARIES_CONCURRENCY and
// AI_SURVEY_ANSWERS_CONCURRENCY, each on a queue that nothing else shares
// (docs/architecture/overview.md#know-the-worker-queues): only the worker
// reads them, empty for the default, 8, and kept as the operator sets them,
// however a deployment starts the worker.

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");

const settings = ["AI_CALL_SUMMARIES_CONCURRENCY", "AI_SURVEY_ANSWERS_CONCURRENCY"] as const;

describe("the worker's slots for call summaries and for survey answers", () => {
  it.each(settings)("%s is empty in the env file and Docker Compose, and kept by the Railway template, on the worker only", (setting) => {
    expect(read(".env.example")).toMatch(new RegExp(`^${setting}=$`, "m"));
    const template = read(".railway/template.ts");
    expect(template.match(new RegExp(`${setting}: preserve\\(\\)`, "g"))).toHaveLength(1);
    // Among the worker's own variables, after the translations' slots.
    expect(template.indexOf(`${setting}: preserve()`)).toBeGreaterThan(template.indexOf("AI_TRANSLATION_CONCURRENCY: preserve()"));
    const compose = read("docker-compose.yml");
    expect(compose.match(new RegExp(`${setting}: \\$\\{${setting}:-\\}`, "g"))).toHaveLength(1);
    expect(compose.indexOf(`${setting}:`)).toBeGreaterThan(compose.indexOf("\n  worker:"));
  });

  it.each(settings)("%s is documented with the other variables, in the guide and on the docs site in each language", (setting) => {
    expect(read("docs/deployment/guide/appendix-a-variables.md")).toMatch(new RegExp(`^\\| \`${setting}\` \\| The worker \\|`, "m"));
    for (const page of ["mintlify/self-hosting/environment-variables.mdx", "mintlify/fr/self-hosting/environment-variables.mdx", "mintlify/es/self-hosting/environment-variables.mdx"]) {
      expect(read(page), page).toMatch(new RegExp(`^\\| \`${setting}\` \\|`, "m"));
    }
  });
});

// Every queue's slots setting is one the worker's start-up check reads, so a
// queue added later can't be given a setting the worker would run past.
describe("the queues the worker runs", () => {
  it("names both queues where the docs list the worker's queues", () => {
    const overview = read("docs/architecture/overview.md");
    expect(overview).toMatch(/^\| `call-summaries` \|/m);
    expect(overview).toMatch(/^\| `survey-answers` \|/m);
  });
});
