# Staging connection-admission isolation

This suite isolates failures that occur before a request reaches the UniRide
payment handler. It sends `GET /health` only. It never authenticates, writes a
wallet, calls Firestore, or invokes Flutterwave. The staging target is frozen to
`https://uniride-api-staging.onrender.com`; both the Node runner and k6 script
reject every other non-loopback host.

The suite answers these questions in order:

1. Can the load-generator machine admit the burst on `127.0.0.1`?
2. Can the same machine admit cold connections through the staging network path?
3. Do gradually pre-established connections materially outperform cold ones?
4. Does the result follow the generator/network or reproduce from a second host?

It does not certify payment correctness or payment throughput.

## Files

- `connection-admission-profile.json`: the simple editable matrix.
- `connection-admission-probe.js`: one k6 cell with synchronized VUs.
- `run-connection-admission-matrix.cjs`: guarded runner and loopback server.
- `analyze-connection-admission.cjs`: raw-evidence reconciliation and reporting.

Each matrix cell runs in a fresh k6 process. A cold cell opens connections at the
synchronized burst epoch. A warm cell spreads one prewarm request per VU across
the configured warmup window, then reuses those VU connections at the burst
epoch. The profile repeats every cell three times by default.

## 1. Verify the local harness

From the repository root:

```powershell
node load-tests/run-connection-admission-matrix.cjs `
  --target loopback `
  --run-id local-connection-smoke `
  --smoke
```

The smoke profile uses 2 and 5 VUs. It creates a private HTTP server bound only
to `127.0.0.1`, runs cold and warm probes, analyzes the results, and shuts the
server down. It must classify the transport result as
`no_transport_failure_observed` and report `Connection-admission result: PASS`.

Use a new run ID for every invocation; the runner refuses to overwrite evidence.

## 2. Run the full loopback matrix

Close unrelated high-network or high-CPU programs first. Then:

```powershell
$env:CONNECTION_PROBE_GENERATOR_ID = 'windows-laptop-local'

node load-tests/run-connection-admission-matrix.cjs `
  --target loopback `
  --run-id local-connection-full
```

A loopback transport failure is classified as
`load_generator_or_local_os`. Resolve that before testing staging.

## 3. Confirm staging and run the matrix

Use the SHA that is currently deployed to the staging API. These variables
exist only in the terminal running the probe; they are not Render variables.

```powershell
$env:LOAD_TEST_TARGET_ENV = 'staging'
$env:API_BASE_URL = 'https://uniride-api-staging.onrender.com'
$env:LOAD_TEST_CONFIRM_API_BASE_URL = $env:API_BASE_URL
$env:CONNECTION_PROBE_CONFIRM = 'probe-staging-health-only'
$env:CONNECTION_PROBE_GENERATOR_ID = 'windows-laptop-home-network'
$env:LOAD_TEST_RELEASE_SHA = '799afb7f815ea9f57f76adbb548caf9a9b85d589'

node load-tests/run-connection-admission-matrix.cjs `
  --target staging `
  --run-id staging-connection-home-01
```

Replace the release SHA when staging is redeployed. Choose a generator ID that
describes the machine/network without including a person's name or secret.

The runner performs a health identity check before launching k6 and requires the
returned service to be `wallet-api` with `releaseEnv: staging`. The k6 script
independently enforces the exact frozen URL and confirmations. Production and
custom remote URLs are not accepted.

An exit code of `2` means the diagnostic completed and found a failed cell. The
report is still complete. Exit code `1` means the harness or evidence failed and
the run must not be interpreted.

## 4. Repeat from an independent network

Copy the same candidate repository and profile to a second machine or controlled
cloud load generator. Use a distinct generator and run ID:

```powershell
$env:CONNECTION_PROBE_GENERATOR_ID = 'cloud-generator-01'

node load-tests/run-connection-admission-matrix.cjs `
  --target staging `
  --run-id staging-connection-cloud-01
```

Do not overlap the two runs. Separate runs distinguish a source-machine/NAT
problem from a reproducible Render-edge or instance-admission limit. After those
individual runs, an intentionally coordinated multi-source test may be used to
measure aggregate capacity, but it is a separate campaign.

## 5. Evidence and interpretation

Evidence is written to:

```text
load-tests/results/connection-admission-<runId>/
```

The directory contains the immutable effective profile, manifest, raw k6 JSON,
per-cell k6 summaries, console logs, and consolidated JSON/CSV/Markdown reports.
The analyzer reconciles summary counts against raw HTTP samples and fails cells
with missing samples or excessive burst-start skew. The manifest records exact
per-cell UTC windows and SHA-256 hashes; the analyzer verifies every evidence
file before interpreting it.

Important report outcomes:

| Classification | Meaning |
|---|---|
| `no_transport_failure_observed` | Every configured request was admitted and healthy; inspect timing gates separately. |
| `load_generator_or_local_os` | Loopback transport failures implicate the generator or OS. |
| `cold_connection_admission_path` | Warm materially outperformed cold; investigate NAT, route, edge and TLS admission. |
| `network_or_render_edge_or_instance_acceptance` | Transport failures persisted and require cross-host/packet evidence. |
| `transport_admitted_http_unhealthy` | Every connection was admitted; non-healthy HTTP responses are reported separately. |

Every failed request retains k6 `error`, `error_code`, protocol and TLS tags.
Status `0` with TCP error codes indicates pre-HTTP transport failure. HTTP 429,
5xx, or an invalid body is admitted traffic and is reported separately. The
staging `/health` route has a 300-request-per-IP, one-minute limiter, so 429s are
expected in larger or repeated same-source cells. They do not fail connection
admission and must not be interpreted as TCP/TLS failures.

## 6. Packet and platform correlation

For one short failing cell, capture client packets with an approved packet tool
and record staging API CPU, memory, instance count, restarts, request count and
latency for the same UTC interval.

- No outbound SYN: generator/OS.
- SYN without SYN-ACK: local NAT, route, or Render edge.
- RST: attribute it to the source IP/device returning the reset.
- Completed TCP but incomplete TLS: edge/TLS path.
- Completed TLS and HTTP: investigate the HTTP/application layer.

Packet captures can contain sensitive unrelated traffic. Limit the capture to
the staging host and test interval, store it as restricted evidence, and do not
commit it.

## 7. Changing load

Edit only these values in `connection-admission-profile.json` for ordinary runs:

```json
{
  "concurrencyLevels": [50, 100, 150, 200, 250, 300, 400, 500],
  "modes": ["cold", "warm"],
  "repetitions": 3
}
```

The runner copies the effective profile into the evidence directory and records
its SHA-256 hash. Never edit evidence after a run. Use a new run ID and rerun.
