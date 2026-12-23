# Telemetry

Domscribe collects anonymous usage statistics, starting with version 0.9.0.

We want to know how many people use Domscribe and how. That is all.
A report contains no code, no file paths and no project names. There is no ID.

## What is sent

At most one report per machine per week. It covers all projects on that machine. This is the whole report:

| Field                  | Values                                                                 | Why we collect it                                                       |
| ---------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `schema`               | `1`                                                                    | Lets the collector tell report formats apart.                           |
| `version`              | A Domscribe version, such as `0.9.0`                                   | Shows which releases are in use.                                        |
| `frameworks`           | `next`, `nuxt`, `react`, `vue`, `other`                                | Shows which frameworks to support first.                                |
| `bundlers`             | `vite`, `webpack`, `turbopack`, `other`                                | Shows which bundlers to support first.                                  |
| `agents`               | `claude-code`, `codex`, `copilot`, `cursor`, `gemini`, `kiro`, `other` | Shows which coding agents people use. Unknown ones are sent as `other`. |
| `os`                   | `linux`, `macos`, `windows`, `other`                                   | Shows which systems to test on.                                         |
| `node`                 | The Node.js major version, such as `24`                                | Shows which Node.js versions to support.                                |
| `activeDays`           | `0`, `1`, `2-3`, `4+`                                                  | Separates daily use from a one-off try.                                 |
| `annotationsCreated`   | `0`, `1-5`, `6-20`, `21-100`, `101+`                                   | Shows whether annotations are being used.                               |
| `annotationsResolved`  | `0`, `1-5`, `6-20`, `21-100`, `101+`                                   | Shows whether annotations get resolved.                                 |
| `firstReportEver`      | `true`, `false`                                                        | Counts new installs without an ID.                                      |
| `firstReportThisMonth` | `true`, `false`                                                        | Counts monthly active installs without an ID.                           |

Every value comes from a fixed list, a range or a version number. There are no free-text fields.

An install is one user account on one machine. One person with two laptops counts twice.

## What is never sent

- Code, file paths, URLs, or project, package and component names.
- Annotation text or prompts.
- Environment variables or values.
- Error messages.
- Any ID, for you, your machine or your project.

## When it is sent

- Domscribe prints a notice once per machine, in the terminal that starts the dev server. The overlay shows it once too. `domscribe init` also prints it.
- Usage is counted on your machine from the start, before the notice. Nothing leaves your machine until 7 days after the notice was first shown. The first report includes everything counted until then. `npx domscribe telemetry off` deletes what was counted.
- After that, at most one report a week is sent, by the Domscribe relay on your machine. Nothing is sent from your browser or your app.
- Nothing is sent when CI is detected.
- One HTTPS request, with a 2-second timeout. There are no retries, and no error is shown if it fails.

## How to turn it off

Any one of these is enough, and "off" always wins:

- Run `npx domscribe telemetry off`. This applies to this machine.
- Set `DOMSCRIBE_TELEMETRY=0` or `DO_NOT_TRACK=1`.
- Set `"telemetry": false` in `domscribe.config.json`. This applies to everyone on the project. The file must be in the app's folder or a parent folder; a config elsewhere, such as a sibling folder that points to the app with `appRoot`, is not used for this.

When Domscribe sees `DOMSCRIBE_TELEMETRY=0` or `DO_NOT_TRACK=1`, it stops sending on that machine for at least 7 days after it last saw it. This covers a relay that was started without it. No notice is shown in that time. A dev server or relay that keeps running does not always renew the 7 days, so keep the variable set everywhere, or run `npx domscribe telemetry off`, which is permanent.

The project setting stops counting and sending for that project only.

`npx domscribe telemetry off`, or **Turn off** on the overlay's notice, also deletes unsent data. The variables and the project setting do not delete what was already counted. It can still be sent later, for example by a relay for another project on this machine, so run `npx domscribe telemetry off` to delete it. Turning telemetry off never sends anything, not even an opt-out event.

Settings are kept in `~/.config/domscribe`, or in `%APPDATA%\domscribe` on Windows. If `XDG_CONFIG_HOME` is set, they are in the `domscribe` folder there instead. Programs with different values have separate settings, notices and weekly reports, so run `telemetry off` with each value.

If Domscribe cannot read or write its telemetry state, telemetry is off.

Other commands:

- `npx domscribe telemetry status` says whether it is on, and why.
- `npx domscribe telemetry show` prints the exact JSON that would be sent. It uses the version of the CLI you run, and `npx` may pick another version than your project uses. So name your project's version, for example `npx domscribe@0.9.0 telemetry show`.
- `npx domscribe telemetry on` only reverses `off`. It does not override the other settings.

## Where it goes and how long it is kept

- Reports go to `telemetry.domscribe.com`.
- The collector rejects any unknown field or value. It stores the report and the week and month it arrived.
- Your IP address is visible in transit, as it is for any web request. We do not use, store or log it, not even for rate limiting.
- Raw reports are deleted within 13 months. Backups keep deleted reports recoverable for up to 35 more days. Weekly and monthly totals are kept.
- We publish totals for finished weeks only. A count from 1 to 9 is shown as "<10". Larger numbers of that week that would give one away are shown the same way or left out. Monthly totals and new installs are not published.
- Anyone can send a fake report to a public endpoint, so the totals are estimates.

## How to check this yourself

- The report schema: [`packages/domscribe-core/src/lib/types/telemetry.ts`](packages/domscribe-core/src/lib/types/telemetry.ts)
- The sender: [`packages/domscribe-relay/src/telemetry/telemetry.ts`](packages/domscribe-relay/src/telemetry/telemetry.ts)
- The collector: [`packages/domscribe-telemetry-collector/`](packages/domscribe-telemetry-collector/)
- Run `npx domscribe telemetry show` to see your pending report.

A test fails if the schema and this file disagree. A new field needs a release note, and shows the notice again.
