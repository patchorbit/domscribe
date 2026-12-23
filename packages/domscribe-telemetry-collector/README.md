# Telemetry collector

Receives the anonymous usage reports described in [TELEMETRY.md](../../TELEMETRY.md). It runs at `telemetry.domscribe.com` as one AWS Lambda function behind an API Gateway HTTP API, with one DynamoDB table. It is not published to npm. The source is here so that you can check what we promise.

| Route             | Response                                                                 |
| ----------------- | ------------------------------------------------------------------------ |
| `POST /v1/report` | 204 if saved. 400 if the report is invalid or over 2 KB. 503 on failure. |
| `GET /v1/totals`  | Totals for the latest 104 weeks and 24 months, up to 1–2 hours old.      |

## What it stores

- **Each report**, as sent, with the ISO week and month it arrived and an expiry date. The key is random. The exact arrival time is not stored: the expiry date is counted from the start of the week.
- **Totals** for each week and month: how many reports had each value. A month counts only an install's first report of that month.

Raw reports expire 385 days after the start of the week they arrived. DynamoDB can take a few days to delete them, so they are gone within 13 months. Point-in-time recovery keeps deleted rows recoverable for up to 35 more days. Totals are kept.

Published counts from 1 to 9 are shown as `"<10"`. If a hidden count could be worked out by subtracting the others from the total, the next smallest count in that field is shown as `"<10"` too, even if it is 10 or more.

## What it never stores

- IP addresses, user agents or any other header. They reach AWS with every web request, but the function does not read them and nothing logs them.
- Any ID for you, your machine or your project.
- Anything outside the fixed report format. One unknown field or value rejects the whole report.

## How to verify that

- [`src/handler.ts`](src/handler.ts) reads only the route, the body and its encoding. In [`src/handler.spec.ts`](src/handler.spec.ts), reading the headers or the request context throws an error.
- [`src/storage.ts`](src/storage.ts) shows every stored field.
- [`src/suppression.ts`](src/suppression.ts) hides small counts.
- [`template.yaml`](template.yaml) has no access logs or tracing. The function's role cannot read raw reports. Rate limiting is one limit for everyone together, not per IP address.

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
- Room to reserve 5 units of Lambda concurrency. New accounts may need a quota increase first.

You also need the public Route 53 hosted zone for the domain. Do not turn on query logging for that zone.

Run from the repository root:

```bash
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
    HostedZoneId="$HOSTED_ZONE_ID"
```

Then check it:

```bash
curl -i https://telemetry.domscribe.com/v1/totals
curl -i -X POST https://telemetry.domscribe.com/v1/report -d '{}' # 400
```

Do not turn on access logs, tracing or Lambda Insights. They can record IP addresses.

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

## Limits

Anyone can send fake reports, so the totals are estimates. The rate limit, five concurrent functions and a cap on table throughput limit the cost. Someone who sends thousands of made-up version numbers could still fill a week's totals (400 KB), and new values would be rejected until the next week.
