# Android Driver Tracking Phase 5 Spec

## Scope

This document records the native Android recovery logic introduced in phase 5 of the driver-tracking robustness migration.

Phase 5 still keeps the native Android path behind the existing compile-time flag:

- `UNIRIDE_ANDROID_NATIVE_DRIVER_TRACKING=false` by default

## Native reconnect recovery

`DriverTrackingCoordinator` now uses `ConnectivityManager.registerDefaultNetworkCallback(...)` through `DriverConnectivityMonitor` to react to validated network changes.

When connectivity returns and the driver is still online, the native coordinator now:

1. reloads the persisted pending payload when one exists,
2. otherwise falls back to the latest known native location sample,
3. posts immediately without waiting for a new location callback,
4. refreshes the persisted snapshot state from the server acknowledgement.

## Native retry and backoff

Native posting now retries delayed failures with exponential backoff:

- 3 seconds
- 6 seconds
- 12 seconds
- 24 seconds
- 45 seconds

The retry path uses the persisted newest pending payload and does not retry auth failures indefinitely.

## Native keepalive heartbeat

While the driver remains online, the native coordinator now runs a keepalive loop that:

- checks every 15 seconds,
- sends a keepalive when no successful post has happened for 30 seconds,
- reuses the latest known valid location sample,
- marks the payload with `isKeepalive` and `heartbeatAtMs`,
- skips keepalive posting when a retry or pending payload is already active.

## Deliverable

Phase 5 is complete when:

1. the native Android service attempts recovery immediately when internet returns,
2. delayed native posts retry with bounded backoff,
3. stationary drivers can stay discoverable through native keepalive posts,
4. the persisted native snapshot reflects recovery, retry, and pending-payload state.
