# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through [GitHub private vulnerability reporting](https://github.com/patchorbit/domscribe/security/advisories/new). Do not open a public issue with the details.

Include the affected package and version, the impact, and steps to reproduce. We will reply in the private report and credit you in the advisory unless you ask us not to.

## Network access

The relay listens on your machine only, unless you set another host. Its only outbound requests are anonymous usage reports, at most one a week. [TELEMETRY.md](./TELEMETRY.md) lists what is sent and how to turn it off.

## Supported versions

Security fixes are released for the latest published minor version. Upgrade all installed `@domscribe/*` packages together.
