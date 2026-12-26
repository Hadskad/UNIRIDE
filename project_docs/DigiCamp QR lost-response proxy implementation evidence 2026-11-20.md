# DigiCamp QR lost-response proxy implementation evidence — 2026-11-20

## Scope

- Purpose: prepare the controlled response-loss harness required by Test 3, step 2 of `DigiCamp wallet production readiness testing`.
- Repository base commit: `d017b7fb22a67ea00b55562bc30c75a955099fce`.
- Implementation: `test-tools/qr-lost-response-proxy`.
- Runtime: Node 22, no third-party runtime or development dependencies.
- Financial activity: none. The fault was not armed against a real payment.

## Implemented controls

- Startup is restricted to `FAULT_PROXY_ENV=staging` and the exact upstream `https://uniride-api-staging.onrender.com`.
- Control routes require a 32–512 character secret compared through fixed-length SHA-256 values with a timing-safe comparison.
- An arm request must identify one staging Student UID, one amount, and exactly one Driver UID or payment code.
- The arm expires after 30–900 seconds and only one interception may run in a process.
- A matched payment response is dropped only after the upstream returns success and an independent authenticated status read confirms the same request ID, transaction ID, Driver, amount, and successful state.
- If confirmation is unavailable or differs, the original upstream response is forwarded and the drill is recorded as failed.
- A second matching financial request during interception is rejected by the proxy and is not forwarded upstream.
- A client disconnect before confirmation is recorded as a failed drill, not a confirmed proxy drop.
- Request and response bodies are bounded. Request bodies, PINs, Firebase tokens, emails, and raw UIDs are not logged.
- Full request IDs are available only through the authenticated in-memory control response. Durable logs retain a SHA-256 prefix because the app's request ID embeds the Student UID.
- Completed evidence is emitted as a sanitized structured log and retained in bounded in-memory history.

## Verification

Commands executed from `test-tools/qr-lost-response-proxy`:

```powershell
npm install --package-lock-only --ignore-scripts
npm run check
npm test
npm audit --omit=dev --audit-level=high
node --test --experimental-test-coverage
```

Results:

| Check | Result |
| --- | --- |
| Syntax check | Pass |
| Automated tests | 12 passed, 0 failed, 0 skipped |
| Package audit | 0 vulnerabilities |
| Overall line coverage | 92.44% |
| Overall branch coverage | 74.18% |
| Overall function coverage | 96.63% |
| `src/config.js` line coverage | 100% |
| `src/proxy.js` line coverage | 86.90% |

The automated suite covers exact staging configuration enforcement, weak-token rejection, bounded configuration, control authentication, ordinary pass-through, secret redaction, confirmation-before-drop, confirmation mismatch fail-safety, nonmatching traffic, expiry, concurrent matching requests, early client disconnects, ambiguous arm rejection, and operator disarm.

## Read-only staging smoke

The proxy was started locally without arming a fault and forwarded `GET /health` to the real staging upstream. Observed result:

```json
{
  "proxyStatus": 200,
  "upstreamOk": true,
  "upstreamService": "wallet-api",
  "upstreamStorage": "firestore",
  "releaseEnv": "staging",
  "faultArmed": false,
  "proxyErrorLogs": 0
}
```

This proves configuration loading and live staging pass-through. It does not certify the financial lost-response scenario.

## Remaining prerequisites for the real drill

1. Review and deploy `render.yaml` as a separate, single-instance staging service with a generated secret control token.
2. Restore the checklist's required staging health; the most recent deep-health observation was degraded.
3. Prepare a supported-flow-funded staging Student and active staging Driver.
4. Build the release staging app with the deployed proxy HTTPS URL.
5. Obtain operator Firebase credentials for the before/after financial audit.
6. Arm one exact payment, perform it once on the physical device, reopen the app, and retain the proxy, app, API, wallet, posting and ledger evidence.

Only the proxy outcome `commit_confirmed_response_dropped`, followed by recovery of the identical receipt without another financial effect, satisfies the drill.
