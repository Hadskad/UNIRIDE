1. mobile recovery flow continuing to work correctly under load: simulate 126 clients simultaneously polling the status endpoint
2. We need to make payment under large simultaneous connection bursts as fast as it is under no load.
3. We need to isolate which component caused the large portion of requests failed before TLS or HTTP
4. The system needs to be strong enough to reliably handle this amount of load very fast, without timeouts, and without failures before TLS or HTTP

Production implications
The two phases exposed four rollout blockers:
1. Too many simultaneous connections are not admitted.
2. Successful payments become too slow near 300–500 concurrent users.
3. Client timeouts expire before some payments commit, creating ambiguous outcomes.
4. Mass status-recovery traffic has not yet been load-tested.