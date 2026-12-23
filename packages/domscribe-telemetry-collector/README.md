# Telemetry collector

Receives the anonymous usage reports described in [TELEMETRY.md](../../TELEMETRY.md). It runs at `telemetry.domscribe.com` as one AWS Lambda function behind an API Gateway HTTP API, with one DynamoDB table. It is not published to npm. The source is here so that you can check what we promise.

| Route             | Response                                                                 |
| ----------------- | ------------------------------------------------------------------------ |
| `POST /v1/report` | 204 if saved. 400 if the report is invalid or over 2 KB. 503 on failure. |
| `GET /v1/totals`  | Totals for up to 53 finished weeks (UTC).                                |

## What it stores

- **Each report**, as sent, with the ISO week and month it arrived and an expiry date. The key is random. The exact arrival time is not stored: the expiry date is counted from the start of the week.
- **Totals** for each week and month: how many reports had each value, and how many were an install's first. A month counts only an install's first report of that month. Versions that are not on the maintainer's list of releases are counted as `other`.

Raw reports expire 385 days after the start of the week they arrived. DynamoDB can take a few days to delete them, so they are gone within 13 months. Point-in-time recovery keeps deleted rows recoverable for up to 35 more days. Totals are kept.

Point-in-time recovery has another effect: by restoring the table to different moments, a maintainer with access to it could work out when a report arrived, for up to 35 days after it did.

## What it publishes

Only finished weeks, so that nobody can read the totals twice and see what one report added. Each week has the number of reports (`active`) and how many had each value.

**No published week shows a count from 1 to 9, and none can be worked out from the published numbers of that week.**

- Such a count is shown as `"<10"`. A week with under 10 reports has no breakdown.
- A larger count is also shown as `"<10"` if it would give a small one away. So `"<10"` can stand for a larger number.
- A field is left out if all its counts would be hidden. So a missing value is either zero or hidden.

The difference between two weeks can be small. It is a change between two separate weeks, not the size of any group.

Monthly totals and new installs are stored but not published, because subtracting weeks from a month could show a hidden count. The maintainer can [read them](#read-the-full-totals-maintainers).

## What it never stores

- IP addresses, user agents or any other header. They reach AWS with every web request, but the function does not read them and nothing logs them.
- Any ID for you, your machine or your project.
- Anything outside the fixed report format. One unknown field or value rejects the whole report.

## How to verify that

- [`src/handler.ts`](src/handler.ts) reads only the route, the body and its encoding. In [`src/handler.spec.ts`](src/handler.spec.ts), reading the headers or the request context throws an error.
- [`src/storage.ts`](src/storage.ts) shows every stored field.
- [`src/suppression.ts`](src/suppression.ts) decides what is published. Its tests try every way to split up to 45 reports over three values.
- [`template.yaml`](template.yaml) has no access logs or tracing. The function's role can add raw reports, but cannot query or list them. Rate limiting is one limit for everyone together, not per IP address.

You cannot check from here that the deployed code matches this source.

## Run the tests

```bash
pnpm install
pnpm exec nx run-many -t test lint typecheck build -p domscribe-telemetry-collector
```

## Deploy (maintainers)

You need, in the same region:

- An issued ACM certificate for the domain.
- An S3 bucket for the uploaded code.
- Room to reserve 20 units of Lambda concurrency. New accounts may need a quota increase first.

You also need the public Route 53 hosted zone for the domain. Do not turn on query logging for that zone.

First, update the version list: add every released version to `KNOWN_VERSIONS` below, including this one. Do this and deploy again **before each Domscribe release**. If you forget, nothing fails, but reports from the new version are counted as `version#other`. The raw reports keep the real version until they expire, but the totals are not corrected.

Run from the repository root:

```bash
KNOWN_VERSIONS=0.9.0 # comma-separated, no spaces, up to 400 characters

pnpm exec nx build domscribe-telemetry-collector

mkdir -p tmp
aws cloudformation package \
  --template-file packages/domscribe-telemetry-collector/template.yaml \
  --s3-bucket "$DEPLOY_BUCKET" \
  --output-template-file tmp/telemetry-collector.yaml

aws cloudformation deploy \
  --template-file tmp/telemetry-collector.yaml \
  --stack-name domscribe-telemetry \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides \
    DomainName=telemetry.domscribe.com \
    CertificateArn="$CERTIFICATE_ARN" \
    HostedZoneId="$HOSTED_ZONE_ID" \
    KnownVersions="$KNOWN_VERSIONS"
```

Then check it:

```bash
curl -i https://telemetry.domscribe.com/v1/totals
curl -i -X POST https://telemetry.domscribe.com/v1/report -d '{}' # 400
```

Do not turn on access logs, tracing or Lambda Insights. They can record IP addresses.

Set up a billing alarm for the account (AWS Budgets), as this is a public endpoint.

### If the first deployment fails

The table is protected, so it can stay behind when CloudFormation rolls back. Find its name, check that it is the new, empty one, and delete it with the `aws dynamodb` commands under [Tear down](#tear-down-maintainers):

```bash
TABLE=$(aws cloudformation describe-stack-resources --stack-name domscribe-telemetry \
  --logical-resource-id Table \
  --query "StackResources[0].PhysicalResourceId" --output text)
echo "$TABLE"
```

Then delete the failed stack with `aws cloudformation delete-stack --stack-name domscribe-telemetry` and deploy again.

## Read the full totals (maintainers)

These numbers have no `"<10"`. Do not publish them, including the monthly ones: together with the public weeks, they could show a small count.

```bash
TABLE=$(aws cloudformation describe-stacks --stack-name domscribe-telemetry \
  --query "Stacks[0].Outputs[?OutputKey=='TableName'].OutputValue" --output text)

# Active and new installs for each week, then for each month. "None" means 0.
for PERIOD in week month; do
  aws dynamodb query --table-name "$TABLE" \
    --key-condition-expression 'pk = :pk' \
    --expression-attribute-values "{\":pk\":{\"S\":\"totals#$PERIOD\"}}" \
    --query 'Items[].{Period: sk.S, Active: active.N, New: new.N}' \
    --output table
done

# Every count for each week. Use totals#month for months.
aws dynamodb query --table-name "$TABLE" \
  --key-condition-expression 'pk = :pk' \
  --expression-attribute-values '{":pk":{"S":"totals#week"}}' \
  --query 'Items' --output json
```

The current week and month are included and still growing.

## Change the report format (maintainers)

The collector must keep accepting every report version that a released client sends. Today it accepts only `schema: 1`. When you add a new version:

1. Accept the new version next to the old ones. Do not replace the old schema.
2. Deploy the collector before you release the client.

Clients mark the week as reported before they send, and never retry. So every report that the collector rejects is lost.

## Tear down (maintainers)

Deleting the stack stops collection and removes everything except the table:

```bash
TABLE=$(aws cloudformation describe-stacks --stack-name domscribe-telemetry \
  --query "Stacks[0].Outputs[?OutputKey=='TableName'].OutputValue" --output text)
echo "$TABLE"

aws cloudformation delete-stack --stack-name domscribe-telemetry
aws cloudformation wait stack-delete-complete --stack-name domscribe-telemetry
```

To delete the data too. This cannot be undone, except from the backup that AWS keeps for 35 days:

```bash
aws dynamodb update-table --table-name "$TABLE" --no-deletion-protection-enabled
aws dynamodb wait table-exists --table-name "$TABLE"
aws dynamodb delete-table --table-name "$TABLE"
```

## Limits and cost

Anyone can send fake reports, so the totals are estimates.

These limits cap the cost of abuse, but do not remove it:

- 5 requests a second (burst 50) for reports, and 1 a second (burst 5) for totals.
- 20 concurrent functions.
- 400 write units and 200 read units a second for the table.

API Gateway accepts bodies up to 10 MB, and our 2 KB check runs after that. So large bodies are billed as more requests and use more function time.

Rough worst cases for one month, at US East list prices in December 2026, without free tiers or tax:

| Attack, all day for 30 days                                   | API Gateway | Lambda | Table writes | Other | Total   |
| ------------------------------------------------------------- | ----------- | ------ | ------------ | ----- | ------- |
| Largest valid reports and totals requests at the full rate    | $16         | $8     | $146         | $75   | ~$250   |
| 10 MB bodies, all functions always busy, all table units used | $262        | $176   | $648         | $135  | ~$1,220 |

This assumes:

- 13 million reports and 2.6 million totals requests.
- First row: 18 write units a report and 100 ms of function time a request.
- "Other" is table reads, about 0.25 MB sent for each totals request, logs, and the first month of storage. Raw reports stay for up to 13 months, so storage adds more each month.
- The data transfer and log prices are approximate.
