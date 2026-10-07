# Unified driver wallet activity rollout

The client switch is controlled by Firebase Remote Config key
`unified_driver_wallet_activity_enabled`. Its in-app default is `false`.
Remote Config is refreshed outside the cold-start critical path; a newly
activated value takes effect on the next app launch.

## Deployment order

1. Deploy the server/worker writers.
2. Deploy `firestore.rules` and `firestore.indexes.json` and wait until the
   `activityOwnerId + createdAt + __name__` index reports ready.
3. From `server/`, run `npm run test:wallet-activity-rules`. This requires the
   Firebase CLI and Java and must pass before rules are deployed.
4. Dry-run the migration from `server/`:
   `npm run backfill:wallet-activity`.
5. Review every reported malformed row. Missing timestamps are intentionally
   not fabricated.
6. Apply the resumable migration:
   `npm run backfill:wallet-activity -- --apply`.
7. Run parity checks:
   `npm run audit:wallet-activity -- --sample-size=100`.
   Any mismatch exits with code 2 and blocks rollout.
8. Release the client while the flag remains off. Verify the legacy fallback.
9. Enable the flag for internal users, then small production cohorts, and
   finally all drivers after latency, listener-error, and projection-lag gates
   pass.

## Rollback

Set `unified_driver_wallet_activity_enabled` to `false`. The next app launch
uses the retained payments/deposits/withdrawals adapter and legacy indexes.
Do not remove legacy rules or indexes until the oldest supported rollback
client has expired.

## Required production gates

- Unified parity mismatch count is zero for the rollout cohort.
- Projection repair count converges to zero; missing/malformed sources are
  investigated separately.
- Peak-load tests pass at projected burst traffic, including the unified
  composite index and six-row listener reconnect behavior.
- P50/P95/P99 cache render and server-confirmed latency, listener errors,
  initial documents returned, and local acknowledgement persistence failures
  remain within the release SLOs.
- No transaction IDs, names, account details, or other personal data are added
  to operational metrics.
