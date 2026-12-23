# Usage Telemetry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Count active Domscribe installs and how they are used, on by default, with a notice first and nothing identifying sent.

**Architecture:** `@domscribe/core` owns the strict report schema, shared by client and collector. `@domscribe/relay` keeps one machine-level state file, shows the notice, and sends at most one report per ISO week. A private `domscribe-telemetry-collector` package runs as an AWS Lambda behind an API Gateway HTTP API, storing to DynamoDB.

**Tech Stack:** TypeScript, Zod 4, Vitest, Fastify, Commander, Lit, AWS Lambda (Node 24), API Gateway, DynamoDB, CloudFormation.

**Spec:** `docs/superpowers/specs/2026-12-22-usage-telemetry-design.md`

## Global Constraints

- Nothing is sent before the notice is shown, or within 7 days of it.
- A report has no code, paths, URLs, names, annotation text, environment values, error text or ID. No free-text fields.
- "Off" always wins. If state or project config cannot be read, telemetry is off.
- Telemetry never throws into a caller, never delays dev-server startup, and never writes to stdout.
- One HTTPS POST, 2-second timeout, no retries, no visible errors.
- No new runtime dependencies in published packages.
- All times are UTC. Weeks are ISO weeks, written `2026-W52`.
- Tests never touch the real home directory or network: inject `configDir`, `env`, `now` and `fetch`. Add `DOMSCRIBE_TELEMETRY=0` to the env of every existing test or script that starts a real relay.
- Commit messages end with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Review Focus

1. **Relay started before the user opted out.** Setting `DO_NOT_TRACK=1` in a new terminal must stop the older relay from sending. (Task 2)
2. **Read-only or missing home directory**, common in containers: no notice on every start, no crash, nothing sent. (Task 2)
3. **Config with only `telemetry` at a monorepo root:** workspace discovery must still find the nested app. (Task 3)
4. **Clock moved backwards or a corrupt date in state:** nothing is sent early. (Task 2)
5. **A malicious web page calling the local relay:** it cannot change the setting, and no route can turn telemetry on. (Task 5)

## Files

| File                                                  | Responsibility                                    |
| ----------------------------------------------------- | ------------------------------------------------- |
| `packages/domscribe-core/src/lib/types/telemetry.ts`  | Report schema, ranges, week helper                |
| `packages/domscribe-relay/src/telemetry/settings.ts`  | Decide on or off, and why                         |
| `packages/domscribe-relay/src/telemetry/store.ts`     | Locked state file                                 |
| `packages/domscribe-relay/src/telemetry/telemetry.ts` | Record, build the report, send                    |
| `packages/domscribe-relay/src/telemetry/notice.ts`    | Notice text and display                           |
| `packages/domscribe-relay/src/telemetry/detect.ts`    | Map package names and MCP clients to fixed values |
| `packages/domscribe-telemetry-collector/`             | Lambda handler, storage, CloudFormation template  |
| `TELEMETRY.md`                                        | Public reference                                  |

---

### Task 1: Report schema and TELEMETRY.md

**Files:**

- Create: `packages/domscribe-core/src/lib/types/telemetry.ts`, `telemetry.spec.ts` beside it, `TELEMETRY.md`
- Modify: `packages/domscribe-core/src/index.ts` (export)

**Interfaces — Produces:**

```ts
export const TELEMETRY_SCHEMA_VERSION = 1;
export const TELEMETRY_FRAMEWORKS = [
  'next',
  'nuxt',
  'react',
  'vue',
  'other',
] as const;
export const TELEMETRY_BUNDLERS = ['vite', 'webpack', 'turbopack'] as const;
export const TELEMETRY_AGENTS = [
  'claude-code',
  'codex',
  'copilot',
  'cursor',
  'gemini',
  'kiro',
  'other',
] as const;
export const TELEMETRY_OS = ['linux', 'macos', 'windows', 'other'] as const;
export const ACTIVE_DAYS = ['0', '1', '2-3', '4+'] as const;
export const COUNT_RANGES = ['0', '1-5', '6-20', '21-100', '101+'] as const;
export const TelemetryReportSchema: z.ZodObject; // strict
export type TelemetryReport = z.infer<typeof TelemetryReportSchema>;
export function toCountRange(n: number): (typeof COUNT_RANGES)[number];
export function toActiveDays(n: number): (typeof ACTIVE_DAYS)[number];
export function isoWeek(date: Date): string;
```

Fields are exactly those in the spec's example. `version` matches `/^\d{1,3}\.\d{1,3}\.\d{1,3}(-(alpha|beta|rc)\.\d{1,3})?$/`. `node` is an integer from 0 to 99. Arrays hold unique values from their list.

- [ ] **Step 1: Write failing tests**
  - The spec's example report parses.
  - Each of these is rejected: an extra field `{ path: '/x' }`, `agents: ['my-agent']`, `version: '1.0.0-acme'`, `frameworks: ['next', 'next']`.
  - `[0, 1, 5, 6, 20, 21, 100, 101].map(toCountRange)` equals `['0','1-5','1-5','6-20','6-20','21-100','21-100','101+']`.
  - `[0, 1, 2, 3, 4, 9].map(toActiveDays)` equals `['0','1','2-3','2-3','4+','4+']`.
  - `isoWeek` gives `2026-W53` for `2027-01-01T00:00:00Z` and `2026-W01` for `2025-12-29T00:00:00Z`.
  - The first-column names in the table under `## What is sent` in `TELEMETRY.md` equal `Object.keys(TelemetryReportSchema.shape)`, and each enum value appears in its field's row.
- [ ] **Step 2:** Run `pnpm exec nx test domscribe-core`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement the module. Write `TELEMETRY.md` with these sections: What is sent (field, values, why we collect it), What is never sent, When it is sent, How to turn it off, Where it goes and how long it is kept, How to check this yourself (links to the schema, sender and collector source).
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit `feat(core): add telemetry report schema`.

### Task 2: State, settings and sending

**Files:**

- Create: `settings.ts`, `store.ts`, `telemetry.ts`, `detect.ts` and `index.ts` under `packages/domscribe-relay/src/telemetry/`, with a `.spec.ts` for the first four
- Modify: `packages/domscribe-core/src/lib/types/config.ts` (add `telemetry: z.boolean().optional()`)

**Interfaces — Consumes:** Task 1. **Produces:**

```ts
// settings.ts
export type OffReason =
  'env' | 'do-not-track' | 'ci' | 'project' | 'user' | 'unreadable';
export interface TelemetryContext {
  configDir?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  fetch?: typeof fetch;
  workspaceRoot?: string;
}
export function getTelemetryStatus(
  ctx?: TelemetryContext,
): { on: true } | { on: false; reason: OffReason };

// store.ts
export interface TelemetryState {
  schema: 1;
  enabled?: false;
  notice?: {
    version: number;
    terminalShownAt?: string;
    overlayShownAt?: string;
  };
  blockedUntil?: string;
  pending: {
    days: string[];
    frameworks: string[];
    bundlers: string[];
    agents: string[];
    created: number;
    resolved: number;
  };
  lastReportedWeek?: string;
  lastReportedMonth?: string;
}
export class TelemetryStore {
  constructor(configDir: string);
  read(): TelemetryState | undefined; // undefined if unreadable or invalid
  update(fn: (s: TelemetryState) => void): boolean; // false if it could not lock or write
}

// telemetry.ts
export const NOTICE_VERSION = 1;
export interface UsageEvent {
  bundler?: string;
  agent?: string;
  created?: number;
  resolved?: number;
}
export function recordUsage(event: UsageEvent, ctx?: TelemetryContext): void;
export function buildReport(
  ctx?: TelemetryContext,
): TelemetryReport | undefined;
export function sendReportIfDue(
  ctx?: TelemetryContext,
): Promise<'sent' | 'not-due' | 'off' | 'failed'>;
export function setTelemetryEnabled(
  on: boolean,
  ctx?: TelemetryContext,
): boolean;

// detect.ts
export function detectFramework(
  workspaceRoot: string,
): (typeof TELEMETRY_FRAMEWORKS)[number];
export function detectAgent(
  clientName: string | undefined,
): (typeof TELEMETRY_AGENTS)[number];
```

Decisions:

- **Config directory:** `$XDG_CONFIG_HOME/domscribe`, else `%APPDATA%\domscribe` on Windows, else `~/.config/domscribe`. The file is `telemetry.json`, mode 0600, written to a temporary file and renamed. A missing file is a valid empty state.
- **Lock:** create `telemetry.lock` with the `wx` flag. Try for up to 100 ms, then give up and return `false`. Remove a lock older than 10 seconds.
- **Order of off checks:** `DOMSCRIBE_TELEMETRY` (`0`, `false`, `off`), then `DO_NOT_TRACK` (anything except empty, `0`, `false`), CI, project, user.
- **CI:** `CI` set to anything except empty, `0` or `false`, or any of `GITHUB_ACTIONS`, `GITLAB_CI`, `BUILDKITE`, `CIRCLECI`, `JENKINS_URL`, `TF_BUILD`, `TEAMCITY_VERSION`, `CODEBUILD_BUILD_ID`, `VERCEL`, `NETLIFY`.
- **Project:** the nearest `domscribe.config.json` at or above `workspaceRoot`. Invalid JSON means `unreadable`.
- **Blocking:** `recordUsage` and `sendReportIfDue` set `blockedUntil` to now plus 7 days when the reason is `env`, `do-not-track` or `ci`.
- **Due when all hold:** status is on; `blockedUntil` is absent or past; `notice.version === NOTICE_VERSION`; the earliest shown time is at least 7 days ago; `isoWeek(now)` differs from `lastReportedWeek`; `pending.days` is not empty. An invalid or future date means not due.
- **Sending:** in one `update`, copy the report, set `lastReportedWeek` and `lastReportedMonth`, and clear `pending`. Only if that returns `true`, POST to `https://telemetry.domscribe.com/v1/report` with `redirect: 'error'` and `AbortSignal.timeout(2000)`. `DOMSCRIBE_TELEMETRY_ENDPOINT` overrides the URL for tests.
- `firstReportEver` is true when `lastReportedWeek` was unset.
- **Agent matching** is a case-insensitive substring match, in this order: `cursor`, `claude`, `codex`, `gemini`, `kiro`, then `copilot` or `visual studio code`. Anything else is `other`.
- **Framework** is the first of `next`, `nuxt`, `vue`, `react` in the workspace `package.json` dependencies or devDependencies.

- [ ] **Step 1: Write failing tests**, each with a temporary `configDir`, fixed `now` and a `fetch` spy
  - Each off switch gives its `reason`, and `fetch` is not called. `on` after `off` does not override `DO_NOT_TRACK=1`.
  - No notice: `not-due`. Notice 6 days 23 hours ago: `not-due`. 7 days ago: `sent`, once. Again in the same week: `not-due`. In the next week after new usage: `sent`.
  - Ten concurrent `sendReportIfDue` calls, from two store instances: one `fetch`.
  - `fetch` rejects or times out: resolves `failed`, and there is no second attempt that week.
  - `firstReportThisMonth` is true, false, then true for reports on 2027-01-04, 2027-01-11 and 2027-02-01.
  - `off` empties `pending` and calls `fetch` zero times.
  - **Privacy:** with workspace `/tmp/acme-secret-app`, package name `acme-secret`, and MCP client `acme-secret-agent`, the request body contains neither `acme` nor `secret`, and passes `TelemetryReportSchema`.
  - **Review Focus 1:** `recordUsage` with `DO_NOT_TRACK=1`, then `sendReportIfDue` with a clean env and the same `configDir`: `not-due`.
  - **Review Focus 2:** when `configDir` cannot be created because its parent is a file, `update` returns `false`, `sendReportIfDue` resolves without throwing, and `fetch` is not called.
  - **Review Focus 4:** a notice date in the future, and one of `"garbage"`: `not-due`.
- [ ] **Step 2:** Run `pnpm exec nx test domscribe-relay`. Expected: FAIL, modules not found.
- [ ] **Step 3:** Implement the five files.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit `feat(relay): add telemetry state, settings and sender`.

### Task 3: CLI commands and optional appRoot

**Files:**

- Create: `packages/domscribe-relay/src/cli/commands/telemetry.command.ts`, `telemetry.command.spec.ts`
- Modify: `cli/program.ts`, `cli/config-loader.ts`, `cli/utils.ts` and their specs; `packages/domscribe-core/src/lib/types/config.ts` (make `appRoot` optional)

**Interfaces — Consumes:** `getTelemetryStatus`, `setTelemetryEnabled`, `buildReport`. **Produces:** `loadAppRoot(configPath: string): string | undefined`.

- [ ] **Step 1: Write failing tests**
  - `telemetry status` prints `Telemetry is on.` or `Telemetry is off: <reason>.` The reasons read: `DOMSCRIBE_TELEMETRY is set`, `DO_NOT_TRACK is set`, `running in CI`, `turned off in domscribe.config.json`, `turned off on this machine`, `settings could not be read`.
  - `telemetry show` prints JSON that parses with `TelemetryReportSchema`, even when telemetry is off. It then says on stderr whether and when it would be sent.
  - `telemetry off` prints `Telemetry is off on this machine. Unsent data was deleted.` and exits 0. If the state cannot be saved, it exits 1 and suggests `DOMSCRIBE_TELEMETRY=0`.
  - `telemetry on` with `DO_NOT_TRACK=1` says telemetry is still off, and why.
  - **Review Focus 3:** with `{ "telemetry": false }` at a repository root and no `appRoot`, `getWorkspaceRoot()` from the root returns `undefined`, and from `apps/web`, which has `.domscribe/`, returns `apps/web`.
- [ ] **Step 2:** Run `pnpm exec nx run-many -t test -p domscribe-core domscribe-relay`. Expected: FAIL.
- [ ] **Step 3:** Implement. A config without `appRoot` is skipped during discovery, and the search continues.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit `feat(cli): add telemetry commands`.

### Task 4: Terminal notice and usage recording

**Files:**

- Create: `packages/domscribe-relay/src/telemetry/notice.ts`, `notice.spec.ts`
- Modify in `packages/domscribe-relay/src/`: `lifecycle/relay-control.ts`, `index.ts`, `cli/init/init-wizard.ts`, `cli/bin/process-entry.ts`, `server/http-server.ts`, `mcp/mcp-adapter.ts`
- Modify: the Vite, Webpack and Turbopack plugins in `packages/domscribe-transform/src/plugins/`, `packages/domscribe-nuxt/src/module.ts`, `packages/domscribe-next/src/with-domscribe.ts`, `packages/domscribe-next/package.json`

**Interfaces — Consumes:** Task 2. **Produces:**

```ts
export const NOTICE_TEXT: string; // the exact terminal block in the spec
export function showTelemetryNotice(
  ctx?: TelemetryContext & { stream?: NodeJS.WriteStream },
): boolean;
// RelayEnsureOptions gains: bundler?: 'vite' | 'webpack' | 'turbopack'
```

Decisions:

- The notice goes to stderr, and only if the stream is a TTY and telemetry is on. It is printed inside `update`, after a successful write test, so an unwritable home directory never prints it repeatedly.
- `ensureRunning` calls `recordUsage` and `showTelemetryNotice` only when `bundler` is given. MCP and `serve` do not pass it, so they stay silent.
- Turbopack workers may have no TTY. `withDomscribe` therefore also calls `showTelemetryNotice` on its development path, loading `@domscribe/relay` through `esmRequire` and ignoring failures. Add it to that package's dependencies.
- Nuxt passes `webpack` when `nuxt.options.builder` is `'webpack'`, otherwise `vite`.
- `http-server.ts` subscribes through `annotationService.onEvent`: created adds 1 to `created`; an update to `processed` adds 1 to `resolved`. It unsubscribes on stop.
- `mcp-adapter.ts` records `detectAgent(this.server.server.getClientVersion()?.name)` once the client has initialized.
- `process-entry.ts` calls `sendReportIfDue` 30 seconds after start and then hourly, on timers with `unref()`, cleared on shutdown.

- [ ] **Step 1: Write failing tests**
  - On a TTY, the notice prints `NOTICE_TEXT` once across two calls and sets `terminalShownAt`. Off a TTY, or with telemetry off, it prints nothing and sets nothing.
  - An older `notice.version` shows the notice again and restarts the 7 days.
  - With an unwritable `configDir`, nothing is printed.
  - `ensureRunning({ bundler: 'vite' })` records `vite`. `ensureRunning({})` prints and records nothing.
  - Creating and then processing an annotation through the relay gives `created: 1, resolved: 1`.
  - An MCP client named `claude-code` is recorded as `claude-code`, and every stdout line from `domscribe mcp` parses as JSON-RPC.
- [ ] **Step 2:** Run `pnpm exec nx run-many -t test -p domscribe-relay domscribe-transform domscribe-next domscribe-nuxt`. Expected: FAIL.
- [ ] **Step 3:** Implement. `init` calls `showTelemetryNotice` just before its closing message.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit `feat: show the telemetry notice and record usage`.

### Task 5: Overlay notice

**Files:**

- Create: `packages/domscribe-relay/src/server/routes/v1/telemetry.route.ts` and spec, `packages/domscribe-overlay/src/components/ds-telemetry-notice.ts` and spec
- Modify: `API_PATHS` in core (`TELEMETRY_NOTICE: '/telemetry/notice'`), relay route and handler barrels, `http-server.ts`, `relay-http-client.ts`, `relay-service.ts`, `ds-overlay.ts`

**Interfaces — Produces:** `GET /api/v1/telemetry/notice` returns `{ show: boolean }`. `POST` to the same path takes `{ action: 'shown' | 'off' }` and returns `{ show: false }`. Client methods: `getTelemetryNotice()` and `postTelemetryNotice(action)`.

- [ ] **Step 1: Write failing tests**
  - `show` is true only when telemetry is on and the overlay has not shown this notice version. After `shown`, it is false.
  - `off` turns telemetry off and empties `pending`.
  - **Review Focus 5:** GET and POST with `Origin: https://evil.example` return 403 and leave the state unchanged. `{ action: 'on' }` returns 400.
  - The card posts `shown` once, after it renders. **OK** only closes it. **Turn off** posts `off`, then reads `Telemetry is off.`
  - If the relay call fails, no card appears and the overlay still works.
- [ ] **Step 2:** Run `pnpm exec nx run-many -t test -p domscribe-relay domscribe-overlay`. Expected: FAIL.
- [ ] **Step 3:** Implement. The card uses the notice text without the command lines, links to `https://domscribe.com/telemetry`, uses existing theme variables, can be reached by keyboard, and is hidden while capturing.
- [ ] **Step 4:** Run it again. Expected: PASS. Check the card in a fixture app in light and dark themes.
- [ ] **Step 5:** Commit `feat(overlay): add the telemetry notice`.

### Task 6: Collector

_The final limits and the weekly-only publishing are described in the [collector README](../../../packages/domscribe-telemetry-collector/README.md). They replace the rates and monthly totals below._

**Files:**

- Create in `packages/domscribe-telemetry-collector/`: `package.json` (`"private": true`), `project.json` (tags `scope:infra`, `type:app`), tsconfig files, `vite.config.ts`, `src/handler.ts`, `src/handler.spec.ts`, `src/storage.ts`, `template.yaml`, `README.md`
- Modify: `nx.json` (`"!domscribe-telemetry-collector"` in `release.projects`)

**Interfaces — Consumes:** `TelemetryReportSchema`, `isoWeek`. **Produces:**

```ts
export interface TelemetryStorage {
  save(
    report: TelemetryReport,
    week: string,
    month: string,
    expiresAt: number,
  ): Promise<void>;
  totals(): Promise<Array<{ period: string; counts: Record<string, number> }>>;
}
export function createHandler(
  storage: TelemetryStorage,
  now?: () => Date,
): APIGatewayProxyHandlerV2;
```

Decisions:

- **Routes:** `POST /v1/report` returns 204, or 400 with an empty body if invalid or over 2 KB. `GET /v1/totals` returns weekly and monthly totals, cached for 1 hour, showing any count under 10 as `"<10"`.
- **Storage:** one on-demand DynamoDB table. `save` uses one transaction to put the raw report under a random key with a 395-day TTL, and to add to the totals for that week and month. The month's active count rises only when `firstReportThisMonth` is true.
- **Privacy:** API Gateway access logging stays off. The handler never reads `requestContext` and never logs the event, body or headers. Rate limiting is API Gateway's overall throttle (20 requests a second, burst 50), so no IP is used at all.
- **Permissions:** the Lambda role can write and query this one table and write its own logs. Logs are kept for 14 days. Deletion protection is on for the table.

- [ ] **Step 1: Write failing tests** with an in-memory `TelemetryStorage`
  - A valid report returns 204 and is saved with the right week, month and expiry.
  - An extra field, malformed JSON and a 3 KB body each return 400 and save nothing.
  - An event containing IP `203.0.113.9` and user agent `acme-agent`: neither appears in the storage calls or in anything passed to `console`, including when storage throws. That case returns 503.
  - Totals of 9 and 10 are returned as `"<10"` and `10`.
- [ ] **Step 2:** Run `pnpm exec nx test domscribe-telemetry-collector`. Expected: FAIL.
- [ ] **Step 3:** Implement the handler, storage and template.
- [ ] **Step 4:** Run it again. Expected: PASS. Run `aws cloudformation validate-template --template-body file://packages/domscribe-telemetry-collector/template.yaml`. Expected: no error.
- [ ] **Step 5:** Commit `feat: add the telemetry collector`.

### Task 7: End-to-end check, docs and release notes

**Files:**

- Create: `scripts/verify-telemetry.mjs`, `docs/releases/0.9.0.md`
- Modify: `README.md`, `TECHNICAL_SPEC.md` (section 11.3), `.github/workflows/ci.yml`, `SECURITY.md` (link)

- [ ] **Step 1:** Write `verify-telemetry.mjs`. It starts a local HTTP server as the endpoint and uses the built CLI and relay with a temporary config directory and project. It asserts: no request without a notice; exactly one valid request with an 8-day-old notice and recorded usage; none with `DO_NOT_TRACK=1`; and that `domscribe serve` becomes healthy within 1 second of its telemetry-off time when the endpoint never answers. A `DOMSCRIBE_TELEMETRY_DELAY_MS` override shortens the 30-second wait. The script must remove `CI` and its related variables from the child environment.
- [ ] **Step 2:** Run `pnpm build && node scripts/verify-telemetry.mjs`. Expected: `4 checks passed`. Add it to the CI `checks` job.
- [ ] **Step 3:** Update the docs. The 0.9.0 notes open with telemetry: what, why, how to turn it off. The README gets a short Telemetry section that links to `TELEMETRY.md`.
- [ ] **Step 4:** Run `pnpm audit --audit-level=high` and `pnpm exec nx run-many -t lint test build typecheck --exclude domscribe-test-fixtures`. Expected: both exit 0.
- [ ] **Step 5:** Commit `docs: document telemetry`.

### Task 8: Go live (each step needs the maintainer's explicit approval)

- [ ] **Step 1:** Maintainer confirms the privacy-rules check in the spec's "Before release" section.
- [ ] **Step 2:** Deploy the collector stack to AWS, with a certificate and Route 53 record for `telemetry.domscribe.com`. Check: a valid POST returns 204, an invalid one 400, and no log line contains the caller's IP. Delete the test data.
- [ ] **Step 3:** Publish `https://domscribe.com/telemetry` from the private `domscribe-website` repository, with the same content as `TELEMETRY.md`.
- [ ] **Step 4:** Before releasing any new version, including this one, add it to the collector's version list (`KNOWN_VERSIONS`) and deploy the collector again. Otherwise its reports are counted as `other`.
- [ ] **Step 5:** Merge, then release 0.9.0. This needs a working npm credential: the current token expires 2026-12-29.
- [ ] **Step 6:** Install 0.9.0 from npm in a clean project. Confirm the notice appears, `telemetry show` matches `TELEMETRY.md`, and `telemetry off` works.
