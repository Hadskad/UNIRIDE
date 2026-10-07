# Mobile Driver Ride Archive

Archived on 2026-10-05 during the driver-side ride cleanup.

This directory preserves the driver ride implementation that was removed from
the active Flutter mobile app:

- Driver ride navigation and request screens from `lib/screens/`
- Driver offer, request, location, and ride action services from `lib/services/`
- Driver ride-specific tests from `test/`

The archive mirrors the original path structure so files can be restored by
moving them back to the repository root. It is intentionally excluded from
analysis and build inputs; do not import files from here directly.
