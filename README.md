<div align="center">

# Codex usage tool

<img src="./codex_icon.webp" alt="Codex usage tool icon" width="128">

**Interactive, offline reports for Codex and OpenAI Platform usage**  
Bring together local sessions, saved usage files and account data across machines. Explore token usage, estimated Codex costs, billed API spend, plan limits and agent activity.

![Demo report in four themes](./demo.png)

</div>

> [!TIP]  
> Using Cline? Try [Cline usage tool](https://github.com/EDM115/cline-usage-tool)!

## What it produces

| File | What you get |
| --- | --- |
| `usage-report.html` | A single interactive file you can open offline. Filter by date, inspect chart details and download individual charts as SVG or PNG. |
| `usage-data.json` | A portable snapshot for rebuilding the report or merging data across machines. It carries the usage, source, coverage and attribution details behind the report. |
| `cost-estimate.csv` | Daily Codex tokens and estimated API-equivalent costs. |
| `platform-costs.csv` | Daily billed API amounts by currency, when Platform Costs data is available. |
| SVG and PNG charts | Standalone exports of heatmaps, trends and other enabled views with data. |

## Preview

[Browse screenshots of every card and its available views](./docs/preview/README.md)  
[See every generated image](https://github.com/EDM115/codex-usage-tool/issues/1)

![Title, controls and summary stats](./docs/preview/overview.png)
![Usage by date](./docs/preview/daily-intensity-daily.png)
![Usage trend](./docs/preview/usage-trend.png)
![Token speed](./docs/preview/token-speed.png)
![Return on investment](./docs/preview/return-on-investment.png)
![Tokens by model](./docs/preview/api-platform-model-tokens.png)
![Billed cost (USD)](./docs/preview/api-platform-cost-usd.png)
![Total usage history by model](./docs/preview/total-usage-history-model.png)
![Local tool calls](./docs/preview/tool-activity-local.png)
![Messages by model](./docs/preview/messages-model.png)
![Tokens by root chat](./docs/preview/delegation-tokens.png)
![Recent plan usage for the weekly allowance](./docs/preview/plan-usage-history-balance-10080.png)
![Allowance by turn start](./docs/preview/plan-usage-history-turn.png)
![Local plan headroom](./docs/preview/plan-usage-history-headroom.png)
![Context pressure](./docs/preview/plan-usage-history-context.png)
![Top chats](./docs/preview/top-chats.png)
![Usage breakdown (one model)](./docs/preview/usage-breakdown-part-05.png)
![Usage breakdown (token breakdown)](./docs/preview/usage-breakdown-part-11.png)
![Usage breakdown (surfaces)](./docs/preview/usage-breakdown-part-12.png)
![Usage breakdown (plugins & skills)](./docs/preview/usage-breakdown-part-13.png)

## Quick start

Install Bun 1.3 or newer, then clone the repo and install its dependencies :

```pwsh
git clone https://github.com/EDM115/codex-usage-tool.git
cd codex-usage-tool
bun install --frozen-lockfile
bun usage generate --out ./usage
```

Open `usage/usage-report.html` in your browser. The tool looks for `CODEX_HOME` and the current user's `.codex` folder. If you're signed in through the Codex CLI, it can also collect account usage. You can start with a saved report, Platform export or credentials instead of a local Codex home.  
To try the report with synthetic data or rebuild a shared report without network access, use `--no-api` with bundled pricing. Replace `./demo.json` with the file you want to open.

```pwsh
bun usage collect --usage-json ./demo.json --no-auto-discovery --no-history --no-api --pricing-source bundled --out ./output/demo-offline
```

Open `output/demo-offline/usage-report.html`. Use `generate` in place of `collect` if you also want standalone chart files. Use `--no-png` to generate SVG files without PNGs.  
To update your checkout, pull the latest changes and run `bun install --frozen-lockfile` again.

## Combine Codex usage

Pass `--codex-home` once per `.codex` directory. `--codex-root` also accepts a parent directory containing `.codex`. The tool adds the auto-discovered homes and deduplicates equivalent paths and symlinks. Use `--no-auto-discovery` to use only the homes and export paths you supply.

```pwsh
bun usage generate --codex-home "C:\Users\EDM115\.codex" --codex-home "D:\Laptop\.codex" --out ./usage
```

Pass `--usage-json` once per saved report to merge it with other files or with local history. You only need to move the JSON between machines.

```pwsh
bun usage generate --usage-json ./laptop/usage-data.json --usage-json ./desktop/usage-data.json --out ./usage
```

- **Usage totals** : The default `hybrid` mode uses the Codex Profile API for account totals when available. It reads local rollouts (`.jsonl`/`.jsonl.zst`) and SQLite records for model, token and session detail. Dashboard analytics (WHAM) adds usage attribution, cloud task metadata, plan limits, messages and tool activity. Use `--source local` for local totals or `--source backend` to skip local parsing.
- **Accounts and overlap** : Several homes can enrich the same account without duplicating its backend totals. The report keeps plan limits per account. Portable files carry opaque account scopes and event identities for later merges. Legacy aggregate-only inputs can trigger an overlap warning when exact deduplication is unavailable.
- **Saved history** : A run reuses `usage-data.json` in its output directory, including dated account buckets the API no longer returns and earlier credit readings. Use `--no-history` to start fresh. Keep a copy of that file when moving to a new output directory.
- **Dates and timezones** : `--from` and `--to` are inclusive and also work with portable inputs that contain event-level data. Saved daily buckets retain their original timezone. All merged files and any explicit `--timezone` must agree. Local collection defaults to `Europe/Paris`.

### Sign in or supply credentials

The tool follows the Codex credential-store setting for each home. The default `file` store reads `auth.json`. `keyring` uses the OS store and `auto` falls back to the file when needed. The tool also supports Codex's encrypted `secret_auth_storage`. Ephemeral credentials stay in the running Codex process. Use `--no-api` to skip live account and Platform requests and OS credential lookups.  
For multiple ChatGPT accounts or API keys, put credentials in the working directory's `.env`. Use unsuffixed names for a single credential or add distinct suffixes such as `_PERSONAL` and `_STUDIO`. A shell variable overrides the matching `.env` variable.

```dotenv
OPENAI_ADMIN_KEY_STUDIO=your-admin-key
OPENAI_API_KEY_PROJECT=your-platform-api-key
CODEX_API_KEY_WORK=your-codex-api-key
CODEX_AUTH_HOME_WORK='C:/Users/you/.codex-work'

CODEX_ACCESS_TOKEN_PERSONAL=your-chatgpt-access-token
CODEX_ACCOUNT_ID_PERSONAL=your-chatgpt-account-id
CODEX_AUTH_JSON_TEAM='{"tokens":{"access_token":"your-team-access-token","account_id":"your-team-account-id"}}'
```

For ChatGPT, use `CODEX_AUTH_JSON` with one line of `auth.json` or pair `CODEX_ACCESS_TOKEN` with `CODEX_ACCOUNT_ID` using the same suffix. Payments require the account ID. An account can collect data without a local home. Use the matching `CODEX_AUTH_HOME` to associate a credential with a home you've selected or the tool has discovered. Codex API-key logins contribute local usage and can collect Platform data.

## OpenAI Platform analytics

### Collect or import usage and costs

Configured `OPENAI_ADMIN_KEY`, `CODEX_API_KEY` and `OPENAI_API_KEY` values enable live Platform collection, including suffixed names. The tool processes the key types in that order and collects data once per distinct key. An Admin key uses the public Organization Usage and Costs APIs. Use `--platform-analytics` to include saved Codex API-key logins or `--no-platform-analytics` to keep imports and skip live Platform requests. [Organization Usage API reference](https://developers.openai.com/api/reference/cli/resources/admin/subresources/organization/subresources/usage)

```pwsh
bun usage generate --platform-analytics --from 2026-11-01 --to 2026-11-30 --out ./usage
```

By default, live collection starts one calendar year before the requested end date or before today in UTC if you omit `--to`. The tool fetches daily Costs and minute-level Activity in the range each endpoint supports. **Export coverage** shows gaps and provisional days. The progress counter starts with complete cached days, then fetches missing dates in chronological order within each capability. The current UTC day is refreshed.  
For **Hosted Containers**, use a signed-in browser. In API Platform, go to **Analytics → Organization analytics → Export → Activity → Hosted Containers**, choose JSON and keep the original filename. Use the same export workflow for the other Activity and Costs files you want to import. [Platform usage dashboard guide](https://help.openai.com/en/articles/10478918-reviewing-api-usage-and-costs)  
The tool looks for recognized export filenames in the working directory and the output directory, including a `platform-exports` subdirectory of either. Use repeatable `--platform-json` for other paths. Both `--no-api` and `--no-platform-analytics` keep imports enabled.

```pwsh
bun usage collect --no-auto-discovery --no-api --pricing-source bundled --platform-json ./completions_usage_2026-11-01_2026-11-01.json --platform-json ./cost_2026-11-01_2026-11-30.json --out ./output/platform
```

Import exports from one organization per run. Export files lack a credential scope. They augment the sole known scope when there is one or appear as a separate source when several scopes exist.

### Read the Platform charts

In **API Platform**, switch between capability activity, models, service tiers, API sources, cache hit rates, billed costs and coverage. Use **Platform credential source** to switch between keys when several sources have results. The first source with usable data feeds the combined overview. Other sources stay in the Platform views because several keys can see the same traffic.  
The combined overview can include attributable Completions, Embeddings and Moderations tokens and billed USD. It keeps dates with possible Codex API-key overlap in the dedicated Platform views. Platform records use UTC dates and Codex rollouts use the report timezone. Hover the combined trend to see the Codex estimate and billed Platform charges as separate amounts.  
Platform chart hovers estimate charges where the usage counters support it. They show the pricing basis and identify missing inputs. Complimentary tokens can show an estimated catalog value alongside their zero charge. For billed amounts, use **Platform costs** or `platform-costs.csv`. The CSV keeps signed adjustments and full numeric precision, while HTML shows monetary amounts to two decimal places. Additional sources use `platform-source-N-costs.csv` and `platform-source-N-*` chart filenames in selector order.

## Explore the report

The report starts with a 30-day view ending at the latest covered usage date. Choose **7d**, **30d**, **90d**, **All time** or enter custom dates. All time spans usage, recorded credit readings and local audits, plus months with payments. **Exact counts** expands abbreviated counts without changing currency or percentage formats.
- **Usage breakdown** : See tokens by model, service tier, surface and reasoning effort. Input details distinguish cached and uncached tokens. Output details show visible and reasoning tokens where recorded. The report retains unattributed tokens and marks missing details as unknown. Hover a model for recorded turn outcomes, wall time and time to first token. Effort, mode and access-program bars show timing for their own groups.
- **Token speed** : Compare assistant-message speed with whole-turn output rate, which includes tool and wait time. Hovers show how many samples support each period. Unmeasured periods stay blank.
- **Tool activity and delegation** : In **Tool activity**, select **Local tool calls** for outcomes and wait times. Overlapping tool calls count once toward turn time. **Delegation** shows root and descendant token usage and the number of direct children per active root.
- **Plan usage history** : [Recent plan usage](#recent-plan-usage) tracks the allowance remaining over time. Switch to a breakdown to see which models, features, surfaces or turn starts used it. Local plan headroom shows the allowance left at the highest recorded usage in each window. Context pressure, compactions and credit balances are also available here.
- **Daily intensity** : Switch the local activity heatmap between weekday-and-hour, calendar-week and running weekly views. The local summary shows the token share of the busiest 10% of chats.

HTML and chart exports use the first available Codex config if it specifies a usable palette or bundled theme name (the fallback is **EDM115**, a theme of my own). Set `--theme` when generating a report or switch themes in the HTML report.

### Open a report with preset options

Append query parameters to the report URL to select options on load, including when opening a local HTML file.

```text
usage-report.html?theme=catppuccin-latte&rangePreset=90d&mode=weekly&rawCounts=true&messagesDimension=surface
usage-report.html?from=2026-09-01&to=2026-12-01&chartStyle=area&limitDimension=credits
usage-report.html?limitDimension=balance&planWindow=10080&rangePreset=30d&chartStyle=bar
```

| Parameter | Values |
|---|---|
| `theme` | Theme ID shown in the picker, such as `EDM115` or `catppuccin-latte` |
| `mode` | `daily`, `weekly`, `cumulative` |
| `chartStyle` | `auto`, `bar`, `area` |
| `rangePreset` | `7d`, `30d`, `90d`, `all` |
| `from`, `to` | Custom boundaries in `YYYY-MM-DD` format. A supplied boundary overrides the preset, and an empty value clears that boundary |
| `rawCounts` | `true` or `1` for exact counts, `false` or `0` for abbreviated counts |
| `heatmapView` | `daily`, `local` |
| `attributionDimension` | `feature`, `model`, `surface`, `turn` |
| `toolActivityView` | `plugins`, `skills`, `local` |
| `messagesDimension` | `model`, `surface` |
| `delegationView` | `tokens`, `fan-out` |
| `limitDimension` | `balance`, `feature`, `model`, `surface`, `turn`, `headroom`, `context`, `credits` |
| `planWindow` | `300` (5-hour) or `10080` (weekly) for `limitDimension=balance` when both windows are available |
| `platformSource` | Source index in dropdown order, starting at `0` |
| `platformView` | View ID available for the selected source, such as `platform-tokens`, `platform-cost-usd` or `platform-coverage` |

Omitted, invalid and unavailable options fall back to the report defaults. A reversed custom range falls back to the selected preset or the default date range.

### Recent plan usage

In **Plan usage history → Recent plan usage**, choose the **5-hour** or **Weekly** allowance. Each account has its own chart. The headline can show a newer reading than the history. Hover or use the arrow keys to inspect a sample and its source time in UTC.  
The horizontal axis spans the full range selected in the global date picker. Blank space means no saved history covers those dates. Stripes indicate pending usage between the last history update and the time of collection. **Daily** starts with 64 samples and adds detail for longer ranges. **Weekly** shows the closing balance of each UTC week, including a partial final week. **Cumulative** shows the percentage used since each reset. The window selector chooses the allowance independently of these time modes.  
A dashed **Reset** marks a scheduled reset confirmed by the next reading. The chart estimates a full allowance between that reset and the next reading. A dotted **Global reset** marks an inferred reset when the same plan's allowance increases by at least one percentage point outside a scheduled reset. Nearby labels show a count. Hover to compare the readings. The data cannot establish the exact reset time or who triggered it.  
Choose bars or a stepped area in the global chart style control. Click a bar or use the arrow keys to keep its percentage and timestamp highlighted in SVG and PNG downloads. Click the same bar again or press Escape to clear the selection. `bun usage generate` also writes `plan-balance-5h` and `plan-balance-weekly` charts for available windows, with numbered suffixes for multiple accounts.  
Live collection reads `/wham/usage/plan_limit_balance_history` and caches each account and window under `.cache/codex-usage-tool` for five minutes. Current usage still refreshes. Successful refreshes retain older observations, and a failed refresh can reuse the previous capture. `usage-data.json` includes the readings for offline reports and merging across machines. To import saved API responses with `--analytics-json`, place them in a `plan_limit_balance_history` array with `window_minutes` on each response.

### Credit usage and balances

In **Plan usage history → Credit balances**, each Codex account chart starts from its reported balance and adds back later credit usage to estimate earlier end-of-day balances. A recorded reading takes precedence when available. Hover a point to see its source, estimated USD value and any usage reported for that day by product surface. Missing purchases, grants or adjustments can affect the estimates.  
To import a saved response from `/wham/usage/credit-usage-events`, put its `{"data": [...]}` object under `creditUsageEvents` in your `--analytics-json` file. Portable snapshots keep recorded balances and event fingerprints so a report can rebuild the estimates offline, even when the selected dates end before the balance reading used as an anchor.  
The USD estimate uses a reference rate of **$0.04 per credit**, inferred from the published GPT‑6.2 credit and USD billing rates. Set `--credit-usd-rate <amount>` to use your own USD rate. Use payment history for the amount you paid for credits. [OpenAI pricing](https://learn.chatgpt.com/docs/pricing)  
A signed-in ChatGPT account can contribute a Codex balance in credits. Each run carries the readings forward from the output JSON or a supplied snapshot. For API Platform or Daybreak, use `--credit-balances-json <path>` to import dated USD readings. Keep the same label for each wallet over time. Use a day (`YYYY-MM-DD`) or a UTC ISO timestamp.

```json
[
  { "wallet": "api-platform", "label": "Personal organization", "observedAt": "2026-12-01", "balance": 32.5 },
  { "wallet": "daybreak", "label": "Trial grant", "observedAt": "2026-12-01", "balance": 500 }
]
```

For OpenAI Platform, record the remaining amount from [Billing overview](https://platform.openai.com/settings/organization/billing/overview) or a specific grant from [Credit grants](https://platform.openai.com/settings/organization/billing/credit-grants). For Daybreak, use the remaining balance shown for the grant or funding account.

### Subscription ROI and estimated costs

**Return on investment** compares recorded Codex payments with the API-equivalent value of Codex usage. The summary uses the selected dates. The monthly chart includes payments and usage from the first day of the start month through the selected end date. Each payment counts in full on its recorded date. Month-only payments use the first day of the month. Platform charges appear in the API Platform views and combined trend. ROI and `cost-estimate.csv` use Codex data.
- `Value coverage = estimated API value / amount paid × 100`.
- `ROI = (estimated API value - amount paid) / amount paid × 100`.
- Both show `N/A` when selected spend is zero. Missing payment evidence appears as unavailable. All time includes months with payments and no recorded Codex usage.

ChatGPT payment history can include subscriptions, manual credit purchases and automatic reloads. Use `--payments-json` to override a month's USD total with a JSON object such as `{"2026-06":24,"2026-07":119.87}`. An override keeps the recorded payment dates when it matches the total, uses the single recorded day if there is one and otherwise uses the first day. Use `--refresh-payments` to bypass the payment cache after a purchase or plan change. The cache lasts up to seven days.  
Codex costs use model and service-tier rates effective on the usage date. For missing model attribution, the tool uses the historical primary Codex model unless you pass `--estimate-model`. By default it checks current OpenAI prices and keeps a bundled price history. Use `--pricing-source bundled` for local-only pricing, `--pricing-source models.dev` for that catalog or `--pricing-json` for custom rates. Cache savings show the estimated difference between uncached and cached input rates. Local rollouts do not provide the cache-write counts needed to estimate those charges.

## CLI reference

| Command | What it does |
| --- | --- |
| `bun usage generate` | Collect usage and write the HTML report, JSON, CSVs and available SVG and PNG charts. |
| `bun usage collect` | Collect usage and write the HTML report, JSON and CSVs. Use this when you only need the interactive report and data files. |
| `bun usage help` | Show the CLI options, section names and examples. `bun usage`, `bun usage --help` and `bun usage -h` also show help. |

The default output directory is `outputs/codex-usage`. Set `--out` to write the report elsewhere.

<details>
<summary>All CLI options</summary>

| Option | What it does |
| --- | --- |
| `--codex-home <path>` | Add a `.codex` directory. Repeat for multiple homes. |
| `--codex-root <path>` | Add a `.codex` directory or its parent. Repeat for multiple roots. |
| `--usage-json <path>` | Merge a saved `usage-data.json`. Repeat for multiple files. |
| `--no-auto-discovery` | Skip automatic discovery of Codex homes and Platform exports. |
| `--no-history` | Skip the `usage-data.json` already in the output directory. |
| `--source <mode>` | Select `hybrid` (default), `backend` or `local` usage totals. |
| `--profile-json <path>` | Use a saved Codex Profile response. |
| `--analytics-json <path>` | Use a saved WHAM dashboard analytics response. |
| `--payments-json <path>` | Override monthly payments with a `{"YYYY-MM": amount}` JSON object in USD. |
| `--refresh-payments` | Bypass the payment history cache. |
| `--credit-balances-json <path>` | Import dated OpenAI Platform or Daybreak credit balances in USD. |
| `--credit-usd-rate <amount>` | Set the estimated USD value per ChatGPT credit. Defaults to `0.04`. |
| `--platform-analytics` | Enable live Platform collection and include saved Codex API-key logins. |
| `--no-platform-analytics` | Skip live Platform requests. Saved exports still load. |
| `--platform-json <path>` | Import a Platform Activity or Costs export. Repeat for multiple files. |
| `--no-api` | Skip live Profile, WHAM, payment and Platform requests. Use `--pricing-source bundled` for offline pricing. |
| `--base-url <url>` | Set the Codex backend URL. Defaults to `https://chatgpt.com/backend-api`. |
| `--from YYYY-MM-DD` | Set the inclusive start date. Portable inputs need event-level data. |
| `--to YYYY-MM-DD` | Set the inclusive end date. Portable inputs need event-level data. |
| `--timezone <tz>` | Set the IANA timezone for local dates. Local collection defaults to `Europe/Paris`. |
| `--pricing-source <source>` | Use `openai` (default), `models.dev` or `bundled` pricing. |
| `--pricing-json <path>` | Use a custom current-date or effective-dated pricing file. |
| `--estimate-model <model>` | Set the model used to price tokens with missing model attribution. |
| `--out <path>` | Set the output directory. |
| `--sections <list>` | Choose report sections and chart exports. Defaults to `all`. |
| `--no-png` | Skip standalone PNG exports. |
| `--theme <theme>` | Use `config`, `EDM115` or a bundled Codex theme name. Defaults to the config theme when available. |
| `--silent` | Hide action lines, file counts and warnings. Keep progress and the token summary. |
| `--help`, `-h` | Show CLI help. |

</details>

### Report sections

Pass comma-separated names to `--sections` to choose what goes into the HTML and standalone chart exports. The tool applies names in order. `all` selects every section. Prefix a name with `-` to exclude it. A leading exclusion starts from `all`.

| Area | Section names |
| --- | --- |
| Overview and trends | `summary`, `intensity`, `trend`, `speed`, `roi` |
| API Platform | `platform` |
| Local audits | `activity`, `turn-timing`, `tools-local`, `context`, `delegation`, `headroom` |
| Usage breakdown | `models`, `surfaces`, `skills`, `thinking`, `mode`, `cyber`, `token`, `input`, `output`, `details` |
| Usage history | `feature`, `history-model`, `history-surface`, `turn` |
| Tool activity | `tool-plugins`, `tool-skills` |
| Plan history | `plan-balance`, `credits`, `limits-feature`, `limits-model`, `limits-surface`, `limits-turn` |
| Messages | `messages-model`, `messages-surface` |
| Chats and cloud tasks | `chats`, `cloud` |

Use a group name to select or exclude several sections at once. Selecting `turn-timing` also enables `models` so the model bars can show timing on hover.

| Group | Sections it controls |
| --- | --- |
| `breakdown` | `models`, `surfaces`, `skills`, `thinking`, `mode`, `cyber`, `token`, `input`, `output`, `turn-timing` |
| `heatmap` | `intensity`, `activity` |
| `messages` | `messages-model`, `messages-surface` |
| `models` | `models`, `history-model`, `turn-timing` |
| `plan-usage` | `plan-balance`, `limits-feature`, `limits-model`, `limits-surface`, `limits-turn`, `context`, `headroom`, `credits` |
| `skills` | `skills`, `tool-plugins`, `tool-skills` |
| `surfaces` | `surfaces`, `history-surface` |
| `tool-activity` | `tool-plugins`, `tool-skills`, `tools-local` |
| `usage-history` | `feature`, `history-model`, `history-surface`, `turn` |

```pwsh
bun usage generate --sections summary,intensity,trend,platform --out ./output/overview
bun usage collect --sections all,-chats,-cloud --out ./output/share
```

By default, reports can include chat titles and other session metadata. Excluding `chats` removes the Top chats section from HTML and chat metadata from the portable output. Excluding `cloud` drops cloud task records from the portable output. Review generated files before sharing. They omit raw credentials, account IDs, payment transaction IDs and invoice URLs.  
For offline runs, `--profile-json` and `--analytics-json` can supply saved account responses alongside `--usage-json`, `--platform-json` and `--payments-json`. The `--no-api` flag controls account and Platform requests. Add `--pricing-source bundled` to skip network pricing lookups.

## Development

The tracked [demo.json](./demo.json) contains synthetic Codex and Platform usage, payments, credit balances and local audit data. Refresh it with `bun run demo` after report schema changes. Run `bun run demo:report` to regenerate the fixture and load it back into `output/demo/usage-report.html`.  
Run `bun run demo:image` to update `demo.png`. It uses Google Chrome to capture four themes at 1920 × 1080 and saves the source screenshots in `output/demo-capture/`. Set `DEMO_CHROME_PATH` if Chrome is outside its usual location.  
Run `bun run demo:previews` to regenerate the PNGs and gallery under `docs/preview/`. The script opens the synthetic report in headless Chrome and captures the overview and each full card, including every available card dropdown choice. It uses EDM115, Daily, All time and Auto chart with exact counts off. The gallery also includes shorter views of the Usage breakdown split between rows.  
Use `--range 7d`, `30d`, `90d` or `all` for a preset, or give both `--from` and `--to` for custom dates. Write alternate captures to a separate folder with `--out`. Run `bun run demo:previews --help` for the full list of switches.

```pwsh
bun run demo:previews --theme catppuccin-latte --mode weekly --chart area --from 2026-09-01 --to 2026-12-01 --exact-counts --out ./output/previews-weekly
```

```pwsh
bun test
bun run typecheck
```

Keep the HTML self-contained. For model rates, aliases and refresh checks, see the [pricing maintenance guide](./PRICING-MAINTENANCE.md).
