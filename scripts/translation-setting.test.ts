import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// How many translations each copy of the worker runs at once,
// AI_TRANSLATION_CONCURRENCY, on the translations queue that nothing else
// shares (docs/architecture/overview.md#know-the-worker-queues): only the
// worker reads it, empty for the default, 8, and kept as the operator sets
// it, however a deployment starts the worker.

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("the worker's slots for translations", () => {
  it("is empty in the env file and Docker Compose, and kept by the Railway template, on the worker only", () => {
    expect(read(".env.example")).toMatch(/^AI_TRANSLATION_CONCURRENCY=$/m);
    const template = read(".railway/template.ts");
    expect(template.match(/AI_TRANSLATION_CONCURRENCY: preserve\(\)/g)).toHaveLength(1);
    // Among the worker's own variables, after the replies' slots.
    expect(template.indexOf("AI_TRANSLATION_CONCURRENCY: preserve()")).toBeGreaterThan(template.indexOf("AI_TEXT_REPLIES_CONCURRENCY: preserve()"));
    const compose = read("docker-compose.yml");
    expect(compose.match(/AI_TRANSLATION_CONCURRENCY: \$\{AI_TRANSLATION_CONCURRENCY:-\}/g)).toHaveLength(1);
    expect(compose.indexOf("AI_TRANSLATION_CONCURRENCY:")).toBeGreaterThan(compose.indexOf("\n  worker:"));
  });

  it("is documented with the other variables, in the guide and on the docs site in each language", () => {
    expect(read("docs/deployment/guide/appendix-a-variables.md")).toMatch(/^\| `AI_TRANSLATION_CONCURRENCY` \| The worker \|/m);
    for (const page of ["mintlify/self-hosting/environment-variables.mdx", "mintlify/fr/self-hosting/environment-variables.mdx", "mintlify/es/self-hosting/environment-variables.mdx"]) {
      expect(read(page), page).toMatch(/^\| `AI_TRANSLATION_CONCURRENCY` \|/m);
    }
  });
});
