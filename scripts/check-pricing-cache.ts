import { appendFile, mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { OPENAI_PRICING_MARKDOWN_CACHE } from "../src/openai-pricing-cache";

const pricingUrl = "https://developers.openai.com/api/docs/pricing.md";

async function fetchPricingMarkdown(fetcher: typeof fetch): Promise<string | undefined> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await Bun.sleep(1_000 * attempt);
    try {
      const response = await fetcher(pricingUrl, { signal: AbortSignal.timeout(30_000) });
      if (response.ok && response.headers.get("content-type")?.startsWith("text/markdown")) {
        const markdown = await response.text();
        return markdown.trim() ? markdown : undefined;
      }
      await response.body?.cancel();
      if (response.status !== 429 && response.status < 500) return undefined;
    } catch {
      // Retry transient network failures before reporting an inconclusive check
    }
  }
}

const normalizeNewlines = (markdown: string) => markdown.replace(/\r\n/g, "\n").replace(/\n?$/, "\n");

export async function checkPricingCache(fetcher = fetch): Promise<number> {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  const summarize = async (text: string) => {
    if (summaryPath) await appendFile(summaryPath, text + "\n");
  };
  const live = await fetchPricingMarkdown(fetcher);
  if (live === undefined) {
    const message = "Pricing check inconclusive, OpenAI did not return the pricing Markdown";
    console.warn(`${process.env.GITHUB_ACTIONS ? "::warning::" : ""}${message}`);
    await summarize(message);
    return 0;
  }

  const cached = OPENAI_PRICING_MARKDOWN_CACHE
    .replace(/^\n/, "")
    .replace(/\\(?=`|\$\{)/g, "")
    .replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  if (normalizeNewlines(cached) === normalizeNewlines(live)) {
    const message = "OpenAI pricing Markdown matches the bundled cache";
    console.log(message);
    await summarize(message);
    return 0;
  }

  const directory = await mkdtemp(join(tmpdir(), "openai-pricing-check-"));
  const cachedPath = join(directory, "cached.md");
  const livePath = join(directory, "live.md");
  try {
    await Promise.all([
      writeFile(cachedPath, normalizeNewlines(cached)),
      writeFile(livePath, normalizeNewlines(live)),
    ]);
    const diff = Bun.spawnSync([
      "git", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "diff",
      "--no-index", "--no-color", "--no-ext-diff", "--", "cached.md", "live.md",
    ], { cwd: directory });
    if (diff.exitCode !== 1) throw new Error(diff.stderr.toString().trim() || "Could not compare the live pricing Markdown with the cache");
    const message = "OpenAI pricing Markdown differs from the bundled cache";
    const output = diff.stdout.toString().trimEnd();
    console.log(`${message}\n\n${output}`);
    await summarize(`${message}\n\n\`\`\`diff\n${output}\n\`\`\``);
    return 1;
  } finally {
    await Promise.all([rm(cachedPath, { force: true }), rm(livePath, { force: true })]);
    await rmdir(directory);
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await checkPricingCache();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
