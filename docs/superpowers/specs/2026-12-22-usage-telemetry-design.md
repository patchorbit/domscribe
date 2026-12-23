# Anonymous usage telemetry

Status: approved 2026-12-22 (option B). Three details were clarified during planning and are marked _(clarified)_.

## Why

We do not know how many people use Domscribe or how. npm downloads cannot tell us: in the week of 2026-12-15, 130,400 of 130,498 `@domscribe/next` downloads were one old version, which looks like a single automated source.

## Goals

- Count active installs per week and per month.
- See which frameworks, bundlers, agents and versions they use, and whether annotations get resolved.
- Let anyone see what is sent, and turn it off, in under a minute.

## Non-goals

- Who the users are. That is later work and must be voluntary.
- Following one install over time, retention, or error reporting.
- Reaching releases before this one. They will never report.

## This has failed if

- Anything is sent before the user was shown the notice.
- A report contains code, paths, URLs, project, package or component names, annotation text, prompts, environment values, error text, or any ID.
- Telemetry slows down, breaks or adds noise to a dev server, including offline.

## Approaches

- **A. Ask first.** Most trusted, but gives only a minimum count.
- **B. On by default, with a notice and an easy off switch.** Better numbers, with a risk of backlash for a tool that reads source code. **Chosen by the maintainer.**
- **C. Public npm and GitHub numbers only.** No privacy cost, but no view of usage.

The rest of this document is proposed detail for B.

## What the user sees

Printed once per machine, in the terminal that starts the dev server:

```text
[domscribe] Domscribe collects anonymous usage statistics.
            No code, file paths, project names or IDs. Nothing has been sent yet.
            See the exact data:  npx domscribe telemetry show
            Turn it off:         npx domscribe telemetry off
            Details:             https://domscribe.com/telemetry
```

"Nothing has been sent yet" is left out if a report was already sent. _(clarified)_

The overlay shows the same message once, with **OK** and **Turn off** buttons. `domscribe init` prints it too.

**Nothing is sent for 7 days after the notice is first shown.** This gives people time to opt out, and keeps short-lived containers out of the count. The notice counts as shown only when printed to an interactive terminal or rendered in the overlay. An MCP-only session never prints it and never starts the clock.

## Turning it off

Any one of these is enough, and "off" always wins:

- `domscribe telemetry off` (this machine)
- `DOMSCRIBE_TELEMETRY=0` or `DO_NOT_TRACK=1`
- `"telemetry": false` in `domscribe.config.json` (everyone on the project)
- CI is detected

The relay can outlive the terminal that started it. So when any Domscribe process sees an environment off switch, sending stops on that machine for at least 7 days, even if an older relay started without it, and no notice is shown in that time. The project setting stops counting and sending for that project only. _(clarified)_

`domscribe telemetry status` says whether it is on and why. `show` prints the pending report as the exact JSON that would be sent. `on` only reverses `off`; it does not override the other settings. `off` deletes unsent data. No way of turning it off sends anything, not even an opt-out event.

## The report

At most one per machine per week, covering all projects on that machine:

```json
{
  "schema": 1,
  "version": "0.9.0",
  "frameworks": ["next"],
  "bundlers": ["turbopack"],
  "agents": ["claude-code"],
  "os": "linux",
  "node": 24,
  "activeDays": "2-3",
  "annotationsCreated": "6-20",
  "annotationsResolved": "1-5",
  "firstReportEver": false,
  "firstReportThisMonth": true
}
```

- Every value comes from a fixed list, a range or a version number. There are no free-text fields. Unknown agents are sent as `other`.
- There is no install ID. The "first report" flags give weekly, monthly and new-install counts without one.
- An install is one user account on one machine, so one person with two laptops counts twice.

## How it works

- **State** lives in the user's config directory, not the project: notice date, on/off, this week's counts, and the last week and month reported. If it cannot be read or written, telemetry is off.
- **Notice:** `RelayControl.ensureRunning()` is the shared path for the bundler plugins. The relay's own output is discarded, so the calling process must print the notice. MCP also uses this path, and must stay silent.
- **Counting** happens in Domscribe's local processes: the relay, the dev-server plugin and the MCP adapter. **Sending** happens only in the relay. Nothing is sent from the browser or the user's app; the overlay talks only to the local relay. _(clarified: only the plugin knows the bundler, and only the MCP adapter knows the agent.)_
- **Sending:** one HTTPS POST with a 2-second timeout, no retries and no visible errors. The week is marked as reported before sending, under a lock, so several relays cannot double-count.
- **Config:** `appRoot` is currently required in `domscribe.config.json`. It must become optional so a project can set only `telemetry`.

## The collector

- A small endpoint at `telemetry.domscribe.com`, with its source in this repository.
- It rejects any unknown field or value and stores only the report and the week and month it arrived. _(clarified: a week can span two months, so monthly counts need the month.)_
- IP addresses are necessarily visible in transit. They are not used, stored or logged by us, including by the hosting layer. Rate limiting is one limit for everyone together.
- Raw reports are deleted within 13 months, and are recoverable from backups for up to 35 more days. Weekly and monthly totals are kept.
- A public endpoint can be sent fake reports, so the totals are estimates.

## Openness

- `TELEMETRY.md` lists every field, why it is collected, where it goes and how to turn it off. The README and `/telemetry` page link to it.
- The release notes lead with this change, not bury it.
- A test fails if the report schema and `TELEMETRY.md` disagree. Any new field needs a release note and shows the notice again.
- `TECHNICAL_SPEC.md` section 11.3 is updated, since the relay will now make one outbound request.
- Totals for finished weeks are published, without counts from 1 to 9. Monthly totals and new installs are kept for the maintainer.

## Testing

- No request before the notice, within 7 days of it, in CI, or with any off switch set.
- At most one report a week with several relays running.
- A seeded project with distinctive names, paths and annotation text leaks none of them into the report.
- Startup is unaffected when the endpoint is down, slow or blocked.
- MCP standard output stays clean.

## Order of work

1. Collector, `TELEMETRY.md` and the web page.
2. Client: state, notice, commands, counting and sending.
3. Release as 0.9.0, once the endpoint and page are live.

## Left to the builder

Hosting and storage for the collector, the exact ranges, how CI is detected, and the overlay card's styling.

## Before release

The maintainer should confirm that default-on collection without stored IPs or IDs fits the privacy rules that apply to them, particularly for users in the EU and UK. This document is not legal advice.
