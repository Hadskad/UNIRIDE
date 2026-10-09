# One-Request QR/Code Payment Flow

## Summary

- Eliminate the driver-profile GET for scanned QR codes and manually entered payment codes.
- Keep the existing compact `uniride://pay/code/<5-character-code>` QR payload. Do not add the driver ID or name.
- Parse the QR locally, open the payment screen immediately, and resolve/validate the recipient during `POST /wallet/pay-driver`.
- Return the server-authoritative driver name after successful payment for the success dialog.
- "One request" means one payment API request on the normal path when a wallet PIN already exists. Wallet synchronization, PIN setup, and interrupted-payment recovery remain separate network operations.

## API and Data Contracts

- Accept exactly one top-level recipient locator: `paymentCode` for QR/manual-code payments or `driverId` for assigned-driver payments. QR/manual-code requests use:

```json
{
  "paymentCode": "a1b2c",
  "amount": 500,
  "clientRequestId": "qrpay_...",
  "pin": "1234"
}
```

- Assigned-driver requests retain the existing locator:

```json
{
  "driverId": "firebase-driver-id",
  "amount": 500,
  "clientRequestId": "qrpay_...",
  "pin": "1234"
}
```

- Reject requests containing both locators, neither locator, or any unknown fields.
- Add the authoritative resolved driver identity to successful payment and recovery responses using flat fields:

```json
{
  "driverId": "firebase-uid",
  "driverDisplayName": "Ada Driver"
}
```

- Normalize either wire shape to a resolved `driverId` before invoking the existing wallet transaction. Keep payment-operation schema v2 and its current `studentId`/`clientRequestId` key plus resolved `driverId` and amount conflict checks; do not persist the original locator.
- Change pending mobile attempts to a typed recipient instead of mandatory `driverId`. Read and migrate existing v1 attempts as `driverId` attempts so uncertain historical payments remain recoverable.
- Remove the payment-code profile lookup endpoint and client method. Retain driver-ID profile lookup because the assigned-ride path remains outside this optimization.

## Implementation Changes

- QR/manual entry:

  - Replace asynchronous profile resolution with a pure parser returning a typed internal recipient.
  - Accept the existing payment-code URI, bare five-character code, and legacy driver-ID QR URI.
  - Open `PayDriverScreen` without a profile request and show a generic recipient icon/header.


- Payment screen and result:

  - Accept a required internal recipient target and an optional preview profile.
  - QR/manual flows have no preview profile; assigned-driver flows keep their existing profile fetch.
  - Never trust QR-carried display information.
  - Show `driverDisplayName` from the successful server response, including status-recovery success, rather than from the preview profile.

- Server processing:

  - Strictly enforce an exclusive-or rule for top-level `paymentCode` and `driverId`, and reject extra, missing, or mixed recipient fields.
  - Resolve `paymentCode` with exactly one read of the existing code-index document. Start that read alongside the controller's existing wallet-security and student-profile reads, but preserve PIN-error precedence so code-resolution results are never disclosed when PIN authorization fails.
  - Pass the resolved `driverId` into the existing `payDriverWithWallet` path. Do not re-read the code index or add another driver-profile lookup: the current Firestore transaction already validates self-payment, the driver profile and payment eligibility, balance, server pricing, idempotency, ledgers, and wallet mutations atomically.
  - Add `driverId` and `driverDisplayName` to fresh, idempotent, and status-recovery responses using values already loaded by the transaction and already stored in the successful payment-operation record; perform no additional read.
  - Preserve the current payment logging and redaction behavior. Do not add a second logging path or log the PIN, request body, payment code, or QR payload.

- QR generation:

  - Preserve the current 24-byte payload; a typical UID payload would be about 49 bytes and visibly denser.
  - Change the renderer from fixed Version 2 to `QrVersions.auto` with error rendering, while retaining error correction level M. The current payload should remain the same physical version, while future payload mistakes fail safely. This follows [qr_flutter's automatic version guidance](https://pub.dev/documentation/qr_flutter/latest/) and DENSO WAVE's [capacity/version guidance](https://www.qrcode.com/en/about/version.html/versionPage/index.html).
  - Keep payment codes immutable and permanently non-reusable; they are public locators, not authentication credentials.

## Test and Acceptance Plan

- Mobile tests:

  - QR and manual-code parsing performs no HTTP request.
  - A normal QR/code payment performs exactly one REST request: `POST /wallet/pay-driver`.
  - Assigned-driver payment retains its current profile GET.
  - Generic pre-payment UI works without a driver profile or network image.
  - Confirmation shows amount, ₦10 charge, total debit, and payment code.
  - Success and recovered success show the server-returned name.
  - Pending-attempt retry reuses the same request ID and recipient.
  - v1 pending-attempt migration preserves recovery.
  - Invalid QR/code input is rejected locally.

- Server tests:

  - Strict top-level `paymentCode`/`driverId` exclusive-or validation and normalization.
  - The payment-code path performs one code-index read and no additional driver-profile read outside the existing payment transaction.
  - PIN errors take precedence over code-resolution errors; unknown, disabled, and self recipients move no money.
  - The existing transaction continues to validate the resolved driver profile and payment eligibility.
  - The same request ID, resolved driver ID, and amount is idempotent; a changed resolved driver or amount produces `IDEMPOTENCY_CONFLICT`.
  - Successful POST and status recovery return identical resolved driver identity.
  - QR generation remains scannable with the current payload and automatic version selection.

- Acceptance criteria:

  - Network inspection shows no driver-profile GET after a QR scan or manual code entry.
  - Happy-path payment has one payment API request.
  - Existing wallet accounting, ₦10 service charge, PIN lockout, and recovery invariants remain unchanged.
  - Run targeted Flutter payment/QR tests and the complete server `npm test` suite before cutover.

## Rollout and Explicit Assumptions

- Treat this as a pre-production coordinated breaking cutover: update the server and mobile client together, with no legacy production-client compatibility window.
- Validate in staging with successful, insufficient-balance, disabled-driver, wrong-PIN, timeout-after-commit, and idempotent-retry scenarios before promotion.
- Firestore wallet listeners are not counted as payment API calls.
- PIN setup and uncertain-payment recovery are exceptional multi-call paths.
