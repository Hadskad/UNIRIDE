For driver withdrawal, the high-end flow should be:

Driver requests withdrawal
↓
Backend locks the amount from driver wallet
↓
Backend creates withdrawal record
↓
Backend sends payout request to Flutterwave Transfer API
↓
Flutterwave processes bank transfer
↓
Webhook confirms success/failure
↓
Backend finalizes withdrawal
↓
Driver sees completed/failed status

The key idea is:

Do not immediately remove the money permanently. Move it from availableBalance to pendingWithdrawalBalance first.

That keeps it fast for the driver and safe for UniRide.

1. The best withdrawal model

Use a two-balance wallet:

wallets/{driverId}
{
  availableBalance: 5000,
  pendingWithdrawalBalance: 0,
  currency: "NGN"
}

When driver requests ₦2,000:

Before:
availableBalance = ₦5,000
pendingWithdrawalBalance = ₦0

After request:
availableBalance = ₦3,000
pendingWithdrawalBalance = ₦2,000

The driver can no longer spend or withdraw that ₦2,000 again, but you have not fully marked it as paid out yet.

After Flutterwave confirms successful transfer:

availableBalance = ₦3,000
pendingWithdrawalBalance = ₦0
totalWithdrawn = ₦2,000

If Flutterwave says failed:

availableBalance = ₦5,000
pendingWithdrawalBalance = ₦0

The money is returned to the driver wallet.

2. High-end withdrawal lifecycle
Step 1: Driver adds bank account

Before withdrawal, driver must save/verify bank details.

Driver enters:

Bank name
Account number

Your backend should:

Fetch bank list from Flutterwave
Resolve account name
Show account name to driver
Driver confirms
Save bank account token/details

Never let the driver withdraw to an unverified account name.

Step 2: Driver requests withdrawal

Driver enters:

Amount: ₦2,000
Bank: GTBank - ****1234

Then confirms with:

Wallet PIN / biometric

Flutter app calls:

POST /wallet/withdrawals/request

Backend checks:

Driver is authenticated
Driver role is driver
Driver account is active
Bank account is verified
Amount is valid
Balance is enough
PIN is correct
No fraud hold
Daily limit not exceeded
Step 3: Backend locks amount

Inside a database transaction:

Read driver wallet
Check availableBalance >= amount
Decrease availableBalance
Increase pendingWithdrawalBalance
Create withdrawal record with status = processing
Create ledger entry: withdrawal_pending
Commit transaction

At this point, the driver sees:

Withdrawal processing

This makes the app feel fast.

Step 4: Backend calls Flutterwave Transfer API

After the wallet amount is locked, backend calls Flutterwave to send money to the driver bank account.

Flutterwave’s transfer docs explain that transfers can be made from your Flutterwave balance to bank accounts, and the API requires details such as account bank, account number, amount, currency, narration, reference, and callback URL depending on the transfer type.

Example concept:

{
  "account_bank": "058",
  "account_number": "0123456789",
  "amount": 2000,
  "currency": "NGN",
  "narration": "UniRide Driver Withdrawal",
  "reference": "UNIRIDE_WD_driver123_20260529_random",
  "callback_url": "https://api.uniride.app/webhooks/flutterwave"
}
Step 5: Flutterwave responds

Flutterwave may return something like:

Transfer created / pending / successful / failed

Do not rely only on the first response.

For high safety, treat the transfer as:

processing

until you get final confirmation through:

Webhook
or
Transfer verification/status check

Flutterwave recommends webhooks for transfer status updates; when a transfer completes or fails, Flutterwave sends a POST request to your webhook URL.

Step 6: Webhook finalizes withdrawal

Flutterwave sends webhook:

transfer.completed
or
transfer.failed

Your webhook endpoint:

POST /webhooks/flutterwave

Backend checks:

Verify webhook secret hash
Find withdrawal by reference
Verify transfer status from Flutterwave if needed
Confirm amount/currency/reference
Finalize once only

Flutterwave’s docs recommend using a secret hash for webhooks because webhook URLs are public. The secret hash should be random and stored as an environment variable on your server.

3. Withdrawal statuses

Use clear statuses:

requested
processing
successful
failed
reversed
review_required

Recommended meaning:

requested = driver submitted withdrawal
processing = money locked and Flutterwave transfer created
successful = Flutterwave confirmed payout
failed = Flutterwave rejected/failed payout
reversed = money returned to driver wallet
review_required = something mismatched or suspicious

For the driver UI, keep it simpler:

Processing
Successful
Failed
4. Database structure
driver_bank_accounts/{bankAccountId}
{
  userId: "driver_123",
  bankName: "GTBank",
  bankCode: "058",
  accountNumberLast4: "6789",
  encryptedAccountNumber: "...",
  accountName: "ABBA MUSA",
  isVerified: true,
  isDefault: true,
  createdAt: serverTimestamp()
}

Store full account number encrypted, or use a secure vault if available. Do not expose full account number back to the app.

withdrawals/{withdrawalId}
{
  withdrawalId: "wd_abc123",
  driverId: "driver_123",

  amount: 2000,
  currency: "NGN",
  feeAmount: 0,
  netAmount: 2000,

  status: "processing",

  bankCode: "058",
  accountNumberLast4: "6789",
  accountName: "ABBA MUSA",

  flutterwaveTransferId: null,
  flutterwaveReference: "UNIRIDE_WD_driver123_20260529_random",

  idempotencyKey: "driver123_request_random",
  failureReason: null,

  createdAt: serverTimestamp(),
  sentToFlutterwaveAt: null,
  completedAt: null
}
wallet_ledger/{ledgerId}

When withdrawal is requested:

{
  userId: "driver_123",
  withdrawalId: "wd_abc123",
  type: "withdrawal_lock",
  direction: "debit_available",
  amount: 2000,
  balanceBefore: 5000,
  balanceAfter: 3000,
  createdAt: serverTimestamp()
}

When successful:

{
  userId: "driver_123",
  withdrawalId: "wd_abc123",
  type: "withdrawal_success",
  direction: "release_pending",
  amount: 2000,
  createdAt: serverTimestamp()
}

When failed/reversed:

{
  userId: "driver_123",
  withdrawalId: "wd_abc123",
  type: "withdrawal_reversal",
  direction: "credit_available",
  amount: 2000,
  createdAt: serverTimestamp()
}
5. Best high-end backend endpoints
Bank setup
GET  /banks/ng
POST /drivers/bank-accounts/resolve
POST /drivers/bank-accounts
GET  /drivers/bank-accounts
DELETE /drivers/bank-accounts/:id
Withdrawal
POST /wallet/withdrawals/request
GET  /wallet/withdrawals
GET  /wallet/withdrawals/:id
Admin/reconciliation
GET /admin/withdrawals
POST /admin/withdrawals/:id/mark-review
POST /admin/withdrawals/:id/reverify
POST /admin/withdrawals/:id/return-funds
Webhook
POST /webhooks/flutterwave
6. Speed + safety strategy

For fast user experience:

Show “Withdrawal processing” immediately after the backend locks funds.

For safety:

Only show “Withdrawal successful” after Flutterwave confirms.

That means the driver gets instant feedback, but your system does not lie.

The UI should say:

Withdrawal processing
Most bank transfers complete shortly.

Not:

Withdrawal completed

until confirmed.

7. Very important safety checks

Before approving withdrawal, check:

Driver KYC/approval status
Wallet PIN
Bank account verified
Minimum withdrawal amount
Maximum withdrawal amount
Daily withdrawal limit
Available balance
No active fraud flag
No unresolved negative balance
No duplicate idempotency key

Recommended MVP limits:

Minimum withdrawal: ₦500
Maximum single withdrawal: ₦20,000
Daily withdrawal limit: ₦50,000

You can increase later.

8. Idempotency

Driver may tap withdrawal twice, or network may retry.

App sends:

clientRequestId

Backend stores it.

If the same request comes again:

Return existing withdrawal record.
Do not create another transfer.

This is critical because duplicate withdrawals are expensive mistakes.

9. What happens if transfer fails?

Example:

Driver requests ₦2,000
Money is locked
Flutterwave transfer fails

Backend should reverse:

pendingWithdrawalBalance -₦2,000
availableBalance +₦2,000
withdrawal.status = failed/reversed

Driver sees:

Withdrawal failed
Money returned to wallet
10. What happens if webhook is delayed?

Add a reconciliation job.

Every few minutes:

Find withdrawals with status = processing
If a provider transfer ID exists, check that exact Flutterwave transfer using a read-only lookup
If successful, finalize
If failed, reverse
If the dispatch response is lost, recover the same create operation at most twice using
the original reference, payload, and Flutterwave idempotency key

There are no automatic or admin retries that create a new payout attempt. A terminal failed
withdrawal returns the full reserved amount, and the driver must submit a new withdrawal
with a new clientRequestId. Idempotent dispatch recovery is only for a lost response and
cannot change the destination, amount, currency, reference, or idempotency key.

For review_required withdrawals, an admin uses Reverify. If the transfer ID was lost, the
admin first finds the transfer in Flutterwave by its unique reference and supplies that ID;
the backend then verifies ID, reference, net amount, currency, and provider status before
changing balances.

This protects you if webhook delays or fails
