# QR lost-response staging proxy

This is a staging-only, one-shot reverse proxy for the DigiCamp QR payment lost-response certification drill. It forwards app API traffic to `uniride-api-staging`, but can be armed to intercept one precisely matched QR payment. For that payment it:

1. waits for the upstream API's successful response;
2. independently reads the payment status using the same Firebase bearer token;
3. requires the same request ID, transaction ID, Driver, amount and `successful` status;
4. closes the downstream connection without forwarding the success response; and
5. automatically disarms and retains sanitized evidence in memory.

It never logs request bodies, wallet PINs, Firebase tokens, email addresses or raw Student/Driver UIDs. The Student and recipient filters are represented by truncated SHA-256 values. The full `clientRequestId`—which currently embeds the Student UID—is available only through the authenticated in-memory control response for reconciliation; durable platform logs contain its SHA-256 prefix instead. `txId` is retained because it is required for the financial audit.

## Safety boundaries

- Startup fails unless `FAULT_PROXY_ENV=staging`.
- Startup fails unless the upstream is exactly `https://uniride-api-staging.onrender.com`.
- An arm request must identify one Student UID, one amount and exactly one Driver UID or payment code.
- The fault expires after 30–900 seconds.
- Only one arm or interception can exist in a process.
- A second payment matching an in-progress interception is rejected by the proxy and is not forwarded upstream.
- If the app disconnects before commit confirmation finishes, the run is recorded as failed rather than as a controlled drop.
- Request and upstream response bodies are bounded to prevent unbounded buffering.
- A mismatched or unavailable status confirmation forwards the original upstream response instead of creating an unconfirmed lost-response drill.
- The service must run as a single instance. Do not enable horizontal scaling for a certification run.
- Do not use this service for production traffic.

## Local checks

Use Node 22:

```powershell
Set-Location test-tools/qr-lost-response-proxy
npm ci
npm test
npm run check
```

## Deployment

Deploy `render.yaml` as a separate staging service with one instance and a publicly trusted HTTPS endpoint. Generate the control token locally and store it as the secret `FAULT_PROXY_CONTROL_TOKEN`; do not paste it into chat or commit it:

```powershell
$bytes = [byte[]]::new(32)
[System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
[Convert]::ToBase64String($bytes)
```

Build the staging app with the deployed proxy URL as `UNIRIDE_API_BASE_URL`. Firebase remains configured for `uniride-staging`.

## Control API

Every control request uses `X-Fault-Control-Token`. Do not use the app's Firebase bearer token for control.

Arm one payment:

```powershell
$headers = @{ 'X-Fault-Control-Token' = $env:FAULT_PROXY_CONTROL_TOKEN }
$body = @{
  expectedStudentUid = '<disposable-staging-student-uid>'
  expectedAmount = 300
  expectedDriverId = '<staging-driver-uid>'
  ttlSeconds = 300
} | ConvertTo-Json

Invoke-RestMethod `
  -Method Post `
  -Uri 'https://<proxy-host>/__fault/arm' `
  -Headers $headers `
  -ContentType 'application/json' `
  -Body $body
```

For payment-code QR tests, replace `expectedDriverId` with `expectedPaymentCode`.

Read state and completed evidence:

```powershell
Invoke-RestMethod `
  -Uri 'https://<proxy-host>/__fault/state' `
  -Headers $headers
```

Disarm before a match:

```powershell
Invoke-RestMethod `
  -Method Post `
  -Uri 'https://<proxy-host>/__fault/disarm' `
  -Headers $headers `
  -ContentType 'application/json' `
  -Body '{}'
```

The required successful outcome is `commit_confirmed_response_dropped`. Any other outcome does not satisfy the drill. Completed evidence is available from the authenticated control API. A more aggressively de-identified form is emitted as the structured `fault_run_completed` platform log event.

## Evidence interpretation

After the response is dropped, reopen the app without clearing its storage or changing users. The app must recover using `GET /wallet/pay-driver/status/:clientRequestId`; the proxy is already disarmed and forwards that request normally.

Retain the proxy evidence alongside the independent wallet audit. Confirm one canonical payment, one posting, two ledger rows, one version increase on each wallet and no second financial effect.
