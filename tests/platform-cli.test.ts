import { accessSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "bun:test";

import { loadUsageDatasets } from "../src/usage-json";

const cli = resolve("src/cli.ts");
const platformKeyName = /^(OPENAI_ADMIN_KEY|CODEX_API_KEY|OPENAI_API_KEY)(?:_[a-z0-9_]+)?$/i;
const from = "2026-10-01";
const to = "2026-10-02";
const fixtures: string[] = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "codex-platform-cli-"));
  fixtures.push(root);
  const preload = join(root, "stub-fetch.ts");
  const fetchLog = join(root, "requests.jsonl");
  writeFileSync(
    preload,
    `import { appendFileSync } from "node:fs";
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const authorization = new Headers(init?.headers).get("authorization");
  appendFileSync(${JSON.stringify(fetchLog)}, JSON.stringify({ path: url.pathname, authorization }) + "\\n");
  const amount = new Map([["Bearer synthetic-org-a", 1.125], ["Bearer synthetic-org-b", 2.25]]).get(authorization);
  if (amount && url.pathname === "/v1/organization/costs") {
    const start = Number(url.searchParams.get("start_time"));
    return Response.json({ object: "page", data: [{ start_time: start, end_time: start + 86400, results: [{ amount: { value: amount, currency: "usd" } }] }], has_more: false });
  }
  return Response.json({ object: "page", data: [], has_more: false, next_page: null });
};`,
  );

  return {
    root,
    output: join(root, "report"),
    preload,
    requests() {
      try {
        accessSync(fetchLog);
      } catch {
        return [];
      }

      return readFileSync(fetchLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { path: string; authorization: string });
    },
  };
}

afterEach(() => {
  for (const root of fixtures.splice(0)) rmSync(root, { force: true, recursive: true });
});

async function collect(
  files: ReturnType<typeof fixture>,
  flags: string[] = [],
  env: Record<string, string> = {},
) {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !platformKeyName.test(key)),
  );
  const child = Bun.spawn(
    [
      process.execPath,
      "--preload",
      files.preload,
      cli,
      "collect",
      "--pricing-source",
      "bundled",
      "--from",
      from,
      "--to",
      to,
      "--out",
      files.output,
      ...flags,
    ],
    {
      cwd: files.root,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...inherited, CODEX_HOME: "", HOME: files.root, USERPROFILE: files.root, ...env },
    },
  );
  const [exit, stderr] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
    new Response(child.stdout).text(),
  ]);

  return { exit, stderr };
}

test.each([
  ["OPENAI_ADMIN_KEY", "/v1/organization/costs"],
  ["CODEX_API_KEY", "/v1/dashboard/organization/costs/export"],
  ["OPENAI_API_KEY", "/v1/dashboard/organization/costs/export"],
])("automatically uses %s for Platform collection", async (name, costsPath) => {
  const files = fixture();
  const result = await collect(files, ["--no-auto-discovery", "--no-history"], {
    [name]: "  synthetic-key  ",
  });

  expect(result.exit, result.stderr).toBe(0);
  expect(files.requests().some(({ path }) => path === costsPath)).toBe(true);
  expect([...new Set(files.requests().map(({ authorization }) => authorization))]).toEqual([
    "Bearer synthetic-key",
  ]);
  expect(result.stderr).not.toContain("synthetic-key");
  expect(result.stderr).toMatch(
    new RegExp(`Platform analytics (ready|partial), [1-9]\\d* network requests, using ${name}`),
  );
});

test("Bun loads the cwd .env and shell values win for the same key", async () => {
  const fromDotenv = fixture();
  writeFileSync(join(fromDotenv.root, ".env"), "OPENAI_API_KEY=synthetic-dotenv\n");
  const dotenvResult = await collect(fromDotenv, ["--no-auto-discovery"]);
  expect(dotenvResult.exit, dotenvResult.stderr).toBe(0);
  expect([...new Set(fromDotenv.requests().map(({ authorization }) => authorization))]).toEqual([
    "Bearer synthetic-dotenv",
  ]);

  const fromShell = fixture();
  writeFileSync(join(fromShell.root, ".env"), "OPENAI_ADMIN_KEY=synthetic-dotenv\n");
  const shellResult = await collect(fromShell, ["--no-auto-discovery", "--platform-analytics"], {
    OPENAI_ADMIN_KEY: "synthetic-admin",
    CODEX_API_KEY: "synthetic-codex",
    OPENAI_API_KEY: "synthetic-openai",
  });
  expect(shellResult.exit, shellResult.stderr).toBe(0);
  expect([...new Set(fromShell.requests().map(({ authorization }) => authorization))]).toEqual([
    "Bearer synthetic-admin",
    "Bearer synthetic-codex",
    "Bearer synthetic-openai",
  ]);
  expect(
    fromShell
      .requests()
      .filter(({ authorization }) => authorization === "Bearer synthetic-admin")
      .every(({ path }) => path.startsWith("/v1/organization/")),
  ).toBe(true);

  const fromCodex = fixture();
  const codexResult = await collect(fromCodex, ["--no-auto-discovery"], {
    CODEX_API_KEY: "synthetic-codex",
    OPENAI_API_KEY: "synthetic-openai",
  });
  expect(codexResult.exit, codexResult.stderr).toBe(0);
  expect([...new Set(fromCodex.requests().map(({ authorization }) => authorization))]).toEqual([
    "Bearer synthetic-codex",
    "Bearer synthetic-openai",
  ]);
});

test("collects named and numbered .env keys once, preserves separate amounts, and restores them offline", async () => {
  const files = fixture();
  writeFileSync(
    join(files.root, ".env"),
    "OPENAI_ADMIN_KEY_1=synthetic-org-a\nOPENAI_ADMIN_KEY_STUDIO=synthetic-org-b\nOPENAI_API_KEY_DUPLICATE=synthetic-org-b\n",
  );
  const result = await collect(files, ["--no-auto-discovery"]);
  expect(result.exit, result.stderr).toBe(0);
  expect([...new Set(files.requests().map(({ authorization }) => authorization))]).toEqual([
    "Bearer synthetic-org-a",
    "Bearer synthetic-org-b",
  ]);
  expect(files.requests().filter(({ path }) => path === "/v1/organization/costs")).toHaveLength(2);
  const output = join(files.output, "usage-data.json");
  let [dataset] = loadUsageDatasets([output]);
  expect(dataset.platform?.costs[0].amount).toBe(1.125);
  expect(dataset.platformSources?.map((source) => source.costs[0].amount)).toEqual([2.25]);
  expect(dataset.platformSources?.[0].scope).not.toBe(dataset.platform?.scope);
  expect(readFileSync(join(files.output, "platform-source-2-costs.csv"), "utf8")).toContain("2.25");
  const html = readFileSync(join(files.output, "usage-report.html"), "utf8");
  expect(html).toContain('aria-label="Platform credential source"');
  expect(html).toContain("OPENAI_ADMIN_KEY_STUDIO");
  expect(html).toContain('data-platform-billed="1.125"');
  expect(html).not.toContain("synthetic-org-");
  expect(readFileSync(output, "utf8")).not.toContain("synthetic-org-");
  const requests = files.requests().length;
  const offline = await collect(files, ["--no-auto-discovery", "--no-api"]);
  expect(offline.exit, offline.stderr).toBe(0);
  expect(files.requests()).toHaveLength(requests);
  [dataset] = loadUsageDatasets([output]);
  expect(dataset.platform?.costs[0].amount).toBe(1.125);
  expect(dataset.platformSources?.map((source) => source.costs[0].amount)).toEqual([2.25]);
});

test("uses a stored Codex API key only for explicit live collection", async () => {
  const files = fixture();
  const home = writeHome(files.root, { auth_mode: "apikey", OPENAI_API_KEY: "synthetic-stored" });
  const flags = ["--no-history", "--no-auto-discovery", "--codex-home", home];

  const local = await collect(files, flags);
  expect(local.exit, local.stderr).toBe(0);
  expect(files.requests()).toEqual([]);

  const enabled = await collect(files, [...flags, "--platform-analytics"]);
  expect(enabled.exit, enabled.stderr).toBe(0);
  expect([...new Set(files.requests().map(({ authorization }) => authorization))]).toEqual([
    "Bearer synthetic-stored",
  ]);
});

test("no-api suppresses both Codex account and Platform requests", async () => {
  const files = fixture();
  const home = writeHome(files.root, {
    tokens: { access_token: "synthetic-account", account_id: "synthetic-id" },
  });
  const result = await collect(
    files,
    ["--no-auto-discovery", "--codex-home", home, "--platform-analytics", "--no-api"],
    { OPENAI_ADMIN_KEY: "synthetic-admin" },
  );

  expect(result.exit, result.stderr).toBe(0);
  expect(files.requests()).toEqual([]);
});

test("imports recognized Platform exports from cwd and the output folder with either live opt-out", async () => {
  for (const optOut of ["--no-platform-analytics", "--no-api"]) {
    const files = fixture();
    const costName = `costs_${from}_${from}.json`;
    const outputExports = join(files.output, "platform-exports");
    mkdirSync(outputExports, { recursive: true });
    writeCosts(join(files.root, costName), from, 1);
    writeCosts(join(outputExports, `organization_costs_${to}_${to}.json`), to, 2);
    writeCosts(join(files.root, "unrelated.json"), to, 500);

    const result = await collect(
      files,
      ["--no-history", optOut, "--platform-analytics", "--platform-json", `./${costName}`],
      { OPENAI_ADMIN_KEY: "synthetic-unused" },
    );
    expect(result.exit, result.stderr).toBe(0);
    expect(files.requests()).toEqual([]);
    expect(result.stderr).toContain("2 JSON exports");
    const platform = loadUsageDatasets([join(files.output, "usage-data.json")])[0].platform;
    expect(platform?.costs.map(({ date, amount }) => [date, amount])).toEqual([
      [from, 1],
      [to, 2],
    ]);

    const explicit = await collect(files, [
      "--no-history",
      "--no-auto-discovery",
      "--no-api",
      "--platform-json",
      costName,
    ]);
    expect(explicit.exit, explicit.stderr).toBe(0);
    expect(
      loadUsageDatasets([join(files.output, "usage-data.json")])[0].platform?.costs.map(
        ({ date }) => date,
      ),
    ).toEqual([from]);
  }
});

test("prints a single missing-key action line and leaves redirected output clean", async () => {
  const files = fixture();
  writeCosts(join(files.root, `costs_${from}_${from}.json`), from, 1);

  const result = await collect(files, ["--platform-analytics", "--no-history"]);
  expect(result.exit, result.stderr).toBe(0);
  expect(result.stderr.match(/^✗ Platform analytics needs an API key[^\n]*$/gm)).toHaveLength(1);
  expect(result.stderr).not.toContain("Platform analytics unavailable");
  expect(result.stderr).not.toMatch(/[\r\x1b]/);
  expect(result.stderr.match(/^\[[▰▱]+\] 100%$/gm)).toHaveLength(1);

  const silent = await collect(files, ["--platform-analytics", "--no-history", "--silent"]);
  expect(silent.exit, silent.stderr).toBe(0);
  expect(silent.stderr).toMatch(/^\[[▰▱]+\] 100%\n$/);

  const fatal = await collect(files, [
    "--platform-analytics",
    "--no-history",
    "--no-auto-discovery",
  ]);
  expect(fatal.exit).toBe(1);
  expect(fatal.stderr.match(/^Platform analytics needs an API key[^\n]*$/gm)).toHaveLength(1);
  expect(fatal.stderr).not.toMatch(/[\r\x1b]/);
});

function writeCosts(path: string, date: string, amount: number): void {
  const start = Date.parse(`${date}T00:00:00Z`) / 1_000;
  writeFileSync(
    path,
    JSON.stringify({
      object: "page",
      data: [
        {
          start_time: start,
          results: [
            { object: "organization.costs.result", amount: { value: amount, currency: "usd" } },
          ],
        },
      ],
      has_more: false,
      next_page: null,
    }),
  );
}

function writeHome(root: string, auth: unknown): string {
  const home = join(root, ".codex");
  mkdirSync(join(home, "sessions"), { recursive: true });
  mkdirSync(join(home, "archived_sessions"));
  writeFileSync(join(home, "auth.json"), JSON.stringify(auth));
  return home;
}
