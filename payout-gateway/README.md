# DigiCamp payout service

This service is the authenticated, static-egress transport for DigiCamp driver withdrawals. It does not own wallet balances, withdrawal policy, ledger state, or finalization.

## Required secrets

- `FLW_CLIENT_ID`
- `FLW_CLIENT_SECRET`
- `FLW_TRANSFER_CALLBACK_URL`
- `PAYOUT_GATEWAY_HMAC_KEYS_JSON`, containing one current and optionally one previous base64-encoded 32-byte key
- `PAYOUT_JOURNAL_HMAC_SECRET`, a separate base64-encoded secret of at least 32 bytes used to authenticate journal payload fingerprints

Ambiguous recovery is deployed disabled. Do not enable it until Flutterwave confirms the idempotency TTL and replay/cache-hit behavior for the live `/direct-transfers` endpoint. Activation additionally requires:

- Fly: `PAYOUT_AMBIGUOUS_RECOVERY_ENABLED=true` and `PAYOUT_PROVIDER_IDEMPOTENCY_TTL_SECONDS=<confirmed-seconds>`.
- Render API and worker: `PAYOUT_AMBIGUOUS_RECOVERY_ENABLED=true`.
- Render API during canary: `WITHDRAWAL_CANARY_DRIVER_IDS_JSON=["<firebase-driver-uid>"]`.

The gateway refuses to start with recovery enabled and no positive confirmed TTL. The API/worker readiness check fails closed unless the gateway advertises `ambiguous_recovery_v1`.

Deploy from the `uniride` directory so the Docker build can include the shared transfer client:

```powershell
fly apps create digicamp-payout-service
fly ips allocate-egress --app digicamp-payout-service -r fra
fly ips list --app digicamp-payout-service
fly volumes create payout_gateway_data --region fra --size 1 --app digicamp-payout-service
fly secrets set FLW_CLIENT_ID=... FLW_CLIENT_SECRET=... FLW_TRANSFER_CALLBACK_URL=... PAYOUT_GATEWAY_HMAC_KEYS_JSON=... PAYOUT_JOURNAL_HMAC_SECRET=... --app digicamp-payout-service
fly deploy --config payout-gateway/fly.toml
fly scale count 1 --app digicamp-payout-service
```

On Windows PowerShell, set the HMAC JSON with the repository helper so native-command
quoting or a byte-order mark cannot corrupt it:

```powershell
$env:PAYOUT_GATEWAY_HMAC_SECRET = $hmacSecret
node payout-gateway/scripts/set-fly-hmac-secret.js
Remove-Item Env:PAYOUT_GATEWAY_HMAC_SECRET
```

Allocate exactly one app-scoped egress pair in `fra` and whitelist its IPv4 in Flutterwave before testing a transfer. Confirm the running Machine uses that IPv4 with the same IPv4-only behavior as the gateway:

```powershell
fly ssh console --app digicamp-payout-service --command "node -e \"require('https').get({hostname:'api.ipify.org',path:'/',family:4},r=>r.pipe(process.stdout))\""
```

Roll out in this order:

1. Deploy Fly, confirm `/healthz`, confirm static IPv4 egress, and call the signed readiness endpoint.
2. Deploy the Render worker in gateway mode and verify reconciliation logs.
3. Deploy the Render API with withdrawals disabled, then enable `WITHDRAWALS_ENABLED=true` only for a controlled NGN 500 end-to-end withdrawal.
4. Confirm the provider transfer, webhook/reconciler finalization, wallet balances, fee journal, and admin record before leaving withdrawals enabled.
5. Remove Flutterwave OAuth credentials from both Render services. Keep `FLW_SECRET_KEY` and `FLW_SECRET_HASH` on Render for existing collection and webhook responsibilities.

On any gateway, provider, amount, ledger, or egress mismatch, set `WITHDRAWALS_ENABLED=false`. Do not configure automatic direct fallback.

To stop automatic ambiguous recovery without changing already committed withdrawal state, set `PAYOUT_AMBIGUOUS_RECOVERY_ENABLED=false` on the API, worker and gateway. Unknown funds remain held. `PAYOUT_SUBMISSIONS_PAUSED=true` stops first submissions but intentionally permits already-admitted ambiguous operations to converge while recovery is enabled.

For HMAC rotation, add the new key to Fly first, switch Render's active key ID and secret, wait at least five minutes, then remove the old Fly key.


-----------------------------------------------------------------------------------

1. Prepare Fly
Sign in at the Fly dashboard.
Create or select the production organization.
Add a valid payment method.
Provision the single encrypted Fly volume declared in `fly.toml`. The SQLite WAL journal on this volume preserves request nonces and provider idempotency results across restarts.
Install and authenticate flyctl from PowerShell:
pwsh -Command "iwr https://fly.io/install.ps1 -useb | iex"
fly auth login
fly auth whoami
Official Windows installation guide
2. Create The App
From the project directory:
cd C:\Users\HP\flutter_projects\uniride-parent-folder\uniride
fly apps create digicamp-payout-service
If the name is unavailable, stop before choosing another name. The name currently appears in both fly.toml and Render’s gateway URL.
Refresh the dashboard. digicamp-payout-service should now appear under Apps.
3. Generate The HMAC Secret
Run this locally:
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
$hmacSecret = [Convert]::ToBase64String($bytes)
$hmacSecret
'{"v1":"' + $hmacSecret + '"}'
Store both outputs in a password manager:
Raw base64 value: used by Render as PAYOUT_GATEWAY_HMAC_SECRET.
JSON value: used by Fly as PAYOUT_GATEWAY_HMAC_KEYS_JSON.
Never commit either value.
4. Add Fly Secrets
In the Fly dashboard:
Open digicamp-payout-service.
Open Secrets.
Add these separately:
Secret	Value
FLW_CLIENT_ID	Flutterwave production v4 client ID
FLW_CLIENT_SECRET	Flutterwave production v4 client secret
FLW_TRANSFER_CALLBACK_URL	https://<production-render-api>/webhooks/flutterwave
PAYOUT_GATEWAY_HMAC_KEYS_JSON	{"v1":"<base64-secret>"}
PAYOUT_JOURNAL_HMAC_SECRET	<separate-base64-secret>


Do not place these values under ordinary environment variables. Do not add FLW_SECRET_KEY or FLW_SECRET_HASH to Fly.
If the dashboard does not expose Secrets before the first deployment, use:
fly secrets set FLW_CLIENT_ID="..." FLW_CLIENT_SECRET="..." FLW_TRANSFER_CALLBACK_URL="https://<production-render-api>/webhooks/flutterwave" PAYOUT_GATEWAY_HMAC_KEYS_JSON='{"v1":"<base64-secret>"}' PAYOUT_JOURNAL_HMAC_SECRET="<separate-base64-secret>" --app digicamp-payout-service
Fly stores secrets encrypted and only exposes their names afterward. Fly secrets documentation
5. Allocate Static Egress
Run:
fly ips allocate-egress --app digicamp-payout-service -r fra
fly ips list --app digicamp-payout-service
Copy the allocated egress IPv4 address. Do not confuse it with Fly’s public ingress/shared IPv4.
Fly static egress is region-specific and currently costs $3.60/month for IPv4. Fly egress documentation
6. Configure Flutterwave
In the Flutterwave production dashboard:
Confirm the account uses v4 live API credentials.
Confirm Transfers via API is enabled.
Add the Fly egress IPv4 to the transfer API IP allowlist.
Confirm the webhook URL is:
https://<production-render-api>/webhooks/flutterwave
Keep the existing webhook secret hash configured.
Flutterwave requires API credentials, a webhook, sufficient balance, and whitelisted source IPs for transfers. Official transfer requirements
7. Create The Durable Journal Volume And Deploy The Gateway
From the uniride directory:
fly volumes create payout_gateway_data --region fra --size 1 --app digicamp-payout-service
fly deploy --config payout-gateway/fly.toml
fly scale count 1 --app digicamp-payout-service
The configuration should produce:
Region: fra
Internal port: 8080
Machine: shared-cpu-1x, 256 MB
Auto-stop: disabled
Minimum running Machines: one
HTTPS enforced
Health check: /healthz
8. Verify In The Dashboard
Open the app and confirm:
Machines: exactly one Machine, running in fra.
Health: health check is passing.
Logs: no startup errors concerning HMAC keys, Flutterwave credentials, or URLs.
Metrics: requests and Machine health appear normally.
No secret values appear in logs.
Test the public health endpoint:
Invoke-RestMethod https://digicamp-payout-service.fly.dev/healthz
Verify actual IPv4 egress:
fly ssh console --app digicamp-payout-service --command "node -e `"require('https').get({hostname:'api.ipify.org',path:'/',family:4},r=>r.pipe(process.stdout))`""
The returned IP must exactly match the IPv4 allowlisted in Flutterwave.
9. Connect Render
Set these on both the production API and withdrawal worker:
WITHDRAWAL_PROVIDER_TRANSPORT=fly_gateway_v1
PAYOUT_GATEWAY_BASE_URL=https://digicamp-payout-service.fly.dev
PAYOUT_GATEWAY_HMAC_KEY_ID=v1
PAYOUT_GATEWAY_HMAC_SECRET=<raw-base64-secret>
WALLET_BANK_ACCOUNT_ENCRYPTION_KEY=<the-existing-stable-wallet-key>
On the API, initially keep:
WITHDRAWALS_ENABLED=false
Deploy the Render worker first, backfill missing withdrawal jobs, and verify `/admin/withdrawals/health` before deploying the API. Follow `docs/withdrawal-production-runbook.md` for the controlled rollout. After gateway verification, remove FLW_CLIENT_ID and FLW_CLIENT_SECRET from Render, while retaining existing collection and webhook credentials.
Finally, enable withdrawals only for a controlled ₦500 test and verify the Flutterwave transfer, webhook/reconciliation, wallet debit, configured fee (currently ₦0), and admin withdrawal record before leaving the feature enabled.
