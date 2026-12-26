Below is a production-grade implementation plan for the UniRide wallet deposit architecture:

Flutter App
↓
POST /wallet/deposit/initiate
↓
Backend creates pending deposit + Flutterwave payment link
↓
Flutter App opens checkout
↓
Flutterwave redirects back
↓
Flutter App calls POST /wallet/deposit/verify
↓
Backend verifies with Flutterwave
↓
Backend credits wallet
↓
Webhook acts as backup

Flutterwave Standard officially works by making a server-side request to create a payment, receiving a hosted payment link, redirecting the customer to pay, and then redirecting the customer back after payment. Flutterwave says the redirect includes status, tx_ref, and transaction_id, and they also send a webhook if webhooks are enabled.

1. Manual Flutterwave dashboard setup
A. Create/prepare Flutterwave account

First, make sure your Flutterwave account is fully set up for business use.

On Flutterwave dashboard:

Complete business profile/KYC.
Add your settlement bank account.
Confirm your account is approved for live transactions.
Choose settlement destination: bank account or Flutterwave for Business wallet.

Flutterwave states that live settlements require account approval/KYC, and that you should add your preferred bank account details or choose F4B wallet as the settlement destination.

B. Get API keys

In Flutterwave dashboard:

Dashboard
→ Settings
→ API Keys / Developers
→ Copy keys

You need:

FLW_PUBLIC_KEY
FLW_SECRET_KEY
FLW_ENCRYPTION_KEY

For this deposit architecture, the important one is the secret key, and it must stay only on your backend. Flutterwave says the secret key gives full access and should only be stored in secure server-side environments, preferably environment variables.

Use:

Test keys for development
Live keys for production

Flutterwave says test and live keys are separate, and test mode data does not affect production transactions.

C. Configure webhooks

In Flutterwave dashboard:

Dashboard
→ Settings
→ Webhooks
→ Add webhook URL

Use something like:

https://api.uniride.app/webhooks/flutterwave

Then:

Enable webhook events.
Set a random secret hash.
Save settings.
Store the same secret hash in your backend environment variables.

Flutterwave’s webhook docs say you configure webhooks under dashboard settings, add your webhook URL, and save the settings. Flutterwave also recommends setting a secret hash so your server can verify that webhook requests are really from Flutterwave.

Backend env:

FLW_SECRET_KEY=FLWSECK_TEST_OR_LIVE_KEY
FLW_WEBHOOK_SECRET_HASH=your_random_secret_hash
FLW_ENV=test
D. Configure payment methods

For UniRide Nigeria, enable the payment methods you actually want users to use, for example:

Card
Bank transfer
USSD
Bank account
OPay, if available and useful

Flutterwave allows payment methods to be enabled/disabled globally in dashboard account settings, and also controlled per transaction using payment_options.

For fastest user experience, I would start with:

card, banktransfer, ussd

But remember: not all payment methods confirm at the same speed. Some payment methods rely more heavily on webhook confirmation. Flutterwave’s USSD docs, for example, say the user completes payment through their bank’s USSD flow and Flutterwave notifies your server through webhook after completion.

E. Configure email notifications/receipts

Flutterwave may send email receipts to customers after successful payment unless disabled. They may also send merchant email notifications.

For UniRide, I’d keep customer receipts enabled at first. Later, you can decide whether in-app transaction receipts are enough.

2. Backend environment setup

Use your backend as the only trusted wallet authority.

Recommended backend stack:

Node.js + Express/Fastify
Firebase Admin SDK
Firestore
Flutterwave API
Redis optional later

Environment variables:

NODE_ENV=production

FLW_SECRET_KEY=FLWSECK-...
FLW_PUBLIC_KEY=FLWPUBK-...
FLW_WEBHOOK_SECRET_HASH=random-long-secret

APP_BASE_URL=https://api.uniride.app
FLW_REDIRECT_URL=https://api.uniride.app/payments/flutterwave/redirect

MIN_DEPOSIT_NGN=100
MAX_DEPOSIT_NGN=20000

Do not put FLW_SECRET_KEY inside Flutter. Flutterwave says the secret key can perform unrestricted actions and should not be included in frontend code or Git repositories.

3. Database design

Use Firestore, but structure it like a financial ledger.

wallets/{userId}
{
  userId: "uid_123",
  role: "student", // or driver
  currency: "NGN",
  availableBalance: 0,
  pendingBalance: 0,
  totalDeposited: 0,
  totalSpent: 0,
  totalWithdrawn: 0,
  updatedAt: serverTimestamp()
}

For the deposit MVP, availableBalance is enough, but pendingBalance becomes useful later for withdrawals, refunds, disputes, and driver payouts.

wallet_transactions/{txId}
{
  txId: "dep_abc123",
  userId: "uid_123",
  type: "deposit",
  direction: "credit",
  amount: 1000,
  currency: "NGN",

  status: "pending", // pending | successful | failed | abandoned
  credited: false,

  provider: "flutterwave",
  txRef: "UNIRIDE_DEP_uid_123_20260527_random",
  flutterwaveTransactionId: null,

  paymentLink: "https://...",
  source: "wallet_screen",

  createdAt: serverTimestamp(),
  verifiedAt: null,
  creditedAt: null,

  failureReason: null
}
wallet_ledger/{ledgerId}

This is optional for MVP but strongly recommended for production.

{
  userId: "uid_123",
  walletTransactionId: "dep_abc123",
  type: "deposit",
  amount: 1000,
  currency: "NGN",
  balanceBefore: 500,
  balanceAfter: 1500,
  createdAt: serverTimestamp()
}

Why this matters:

wallet_transactions = payment event record
wallet_ledger = actual balance movement record
wallets = current balance snapshot

This makes complaints, audits, refunds, and disputes much easier.

4. Backend API design
Endpoint 1: Initiate deposit
POST /wallet/deposit/initiate

Flutter sends:

{
  "amount": 1000
}

Backend must get the user ID from Firebase Auth token, not from the body.

Backend checks
1. Is user authenticated?
2. Is amount a valid number?
3. Is amount >= minimum deposit?
4. Is amount <= maximum deposit?
5. Is currency NGN?
6. Is user allowed to deposit?
7. Rate-limit deposit initiation.

Then backend creates:

wallet_transactions record with status = pending

Then backend calls Flutterwave create payment endpoint.

Flutterwave Standard requires a server-side request to create payment, and Flutterwave returns a payment page link that the customer uses to complete payment.

Example payload:

{
  tx_ref: "UNIRIDE_DEP_uid_123_20260527_random",
  amount: 1000,
  currency: "NGN",
  redirect_url: "https://api.uniride.app/payments/flutterwave/redirect",
  customer: {
    email: "student@example.com",
    name: "Student Name",
    phonenumber: "080..."
  },
  customizations: {
    title: "UniRide Wallet Deposit",
    description: "Fund your UniRide wallet"
  },
  meta: {
    userId: "uid_123",
    purpose: "wallet_deposit"
  }
}

Return to Flutter:

{
  "success": true,
  "txRef": "UNIRIDE_DEP_uid_123_20260527_random",
  "paymentLink": "https://checkout.flutterwave.com/..."
}
Endpoint 2: Flutterwave redirect handler
GET /payments/flutterwave/redirect

Flutterwave redirects here after payment with query parameters like:

status
tx_ref
transaction_id

Flutterwave docs say the redirect includes status, tx_ref, and transaction_id after payment completion.

This endpoint can do either of two things:

Option A — Redirect to app deep link
uniride://deposit-result?status=successful&tx_ref=...&transaction_id=...
Option B — Show small web page

Show:

Payment received. Return to UniRide.

For mobile app experience, use Option A.

Endpoint 3: Immediate verification
POST /wallet/deposit/verify

Flutter sends:

{
  "txRef": "UNIRIDE_DEP_uid_123_20260527_random",
  "transactionId": "123456789"
}

Backend:

1. Authenticate user.
2. Find wallet_transactions where txRef matches.
3. Confirm transaction belongs to authenticated user.
4. Call Flutterwave verify transaction API.
5. Confirm:
   - Flutterwave status is successful
   - tx_ref matches
   - amount is correct
   - currency is NGN
   - transaction not already credited
6. Credit wallet inside database transaction.
7. Mark transaction successful.
8. Return updated wallet balance.

Flutterwave’s transaction verification docs say you should verify the transaction reference, verify status is successful, verify currency, and verify amount before giving value to the user.

Flutterwave has verification endpoints by transaction ID and by transaction reference.

Response:

{
  "success": true,
  "status": "successful",
  "walletBalance": 1500
}

If Flutterwave still says pending:

{
  "success": false,
  "status": "pending",
  "message": "Payment is still being confirmed."
}
Endpoint 4: Webhook backup
POST /webhooks/flutterwave

This is your safety net.

Webhook flow:

1. Receive raw webhook request.
2. Verify Flutterwave webhook secret hash/signature.
3. Extract transaction_id or tx_ref.
4. Call Flutterwave verify endpoint.
5. Confirm status, tx_ref, currency, amount.
6. If already credited, return 200 and do nothing.
7. If not credited, credit wallet.
8. Mark transaction successful.
9. Return 200.

Flutterwave recommends using a webhook secret hash to verify webhook requests, because webhook endpoints are publicly accessible.

Important: webhook and immediate verification must call the same internal function, for example:

confirmFlutterwaveDeposit(txRef, transactionId)

That function must be idempotent.

5. The most important backend function

Your real production logic should be centralized like this:

confirmDeposit(txRef, transactionId)

Pseudo-logic:

async function confirmDeposit({ txRef, transactionId }) {
  // 1. Get pending deposit
  const deposit = await findDepositByTxRef(txRef);

  if (!deposit) {
    throw new Error("Deposit not found");
  }

  // 2. Verify from Flutterwave
  const flwTx = transactionId
    ? await verifyByTransactionId(transactionId)
    : await verifyByTxRef(txRef);

  // 3. Validate
  if (flwTx.status !== "successful") {
    return { status: flwTx.status };
  }

  if (flwTx.tx_ref !== deposit.txRef) {
    throw new Error("Transaction reference mismatch");
  }

  if (flwTx.currency !== "NGN") {
    throw new Error("Currency mismatch");
  }

  if (Number(flwTx.amount) < Number(deposit.amount)) {
    throw new Error("Amount mismatch");
  }

  // 4. Firestore transaction
  await db.runTransaction(async (t) => {
    const freshDeposit = await t.get(depositRef);
    const wallet = await t.get(walletRef);

    if (freshDeposit.data().credited === true) {
      return;
    }

    const balanceBefore = wallet.data()?.availableBalance ?? 0;
    const balanceAfter = balanceBefore + deposit.amount;

    t.set(walletRef, {
      availableBalance: balanceAfter,
      totalDeposited: FieldValue.increment(deposit.amount),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });

    t.update(depositRef, {
      status: "successful",
      credited: true,
      flutterwaveTransactionId: flwTx.id,
      verifiedAt: FieldValue.serverTimestamp(),
      creditedAt: FieldValue.serverTimestamp()
    });

    t.create(ledgerRef, {
      userId: deposit.userId,
      walletTransactionId: deposit.txId,
      type: "deposit",
      amount: deposit.amount,
      currency: "NGN",
      balanceBefore,
      balanceAfter,
      createdAt: FieldValue.serverTimestamp()
    });
  });

  return { status: "successful" };
}

This is the heart of the system.

6. Flutter app implementation plan
A. Deposit screen

User flow:

Wallet Screen
→ Tap Deposit
→ Enter amount
→ Continue
→ Backend creates checkout
→ Open Flutterwave checkout
→ Return to app
→ Confirming deposit...
→ Wallet funded

Deposit button should call:

POST /wallet/deposit/initiate

Then open:

paymentLink

Use:

url_launcher

or an in-app browser package.

For production, I prefer external browser/custom tab first because Flutterwave hosts the sensitive payment UI, reducing your security responsibility.

B. Redirect/deep link handling

Configure deep links:

uniride://deposit-result

or app links:

https://uniride.app/deposit-result

When the app receives:

tx_ref
transaction_id
status

call:

POST /wallet/deposit/verify

Even if status=successful, still verify on the backend. Flutterwave says final verification should be handled server-side before giving value.

C. Wallet balance display

Use real-time listener:

wallets/{uid}

or call:

GET /wallet/me

For a fast feel, use Firestore stream:

StreamBuilder<DocumentSnapshot>(
  stream: FirebaseFirestore.instance
      .collection('wallets')
      .doc(uid)
      .snapshots(),
  builder: ...
)

When backend credits wallet, UI updates instantly.

D. Deposit status screen

Show clear states:

Processing payment...
Confirming deposit...
Wallet funded successfully
Deposit pending
Deposit failed

Do not show “Wallet funded” until backend verification succeeds.

7. Firestore security rules

The app should read wallet data, but never write wallet balances.

Example rule idea:

match /wallets/{userId} {
  allow read: if request.auth != null && request.auth.uid == userId;
  allow write: if false;
}

match /wallet_transactions/{txId} {
  allow read: if request.auth != null &&
    resource.data.userId == request.auth.uid;
  allow write: if false;
}

match /wallet_ledger/{ledgerId} {
  allow read: if request.auth != null &&
    resource.data.userId == request.auth.uid;
  allow write: if false;
}

All writes should happen through Firebase Admin SDK on your backend.

8. Production security checklist
Must-have
Backend authentication using Firebase ID token
Flutterwave secret key only on backend
Webhook secret hash validation
Server-side transaction verification
Amount/currency/tx_ref/status validation
Firestore transaction for wallet credit
Idempotency check: credited == true
Rate limiting
Deposit limits
Logging and monitoring
Never do this
Do not credit wallet from Flutter
Do not trust amount from Flutter after payment
Do not trust only Flutterwave redirect status
Do not expose FLW_SECRET_KEY
Do not use client-side balance updates for real money

Flutterwave specifically recommends verifying amount, currency, transaction reference, and implementing webhooks when applicable.

9. Scalability plan for thousands of users

For thousands of users, the main issue is not Flutterwave itself; it is your backend/database consistency.

A. Keep deposit confirmation lightweight

Your verification endpoint should only do:

Verify payment
Credit wallet
Write transaction record
Return response

Do not do heavy work there.

Send optional notifications later using a queue.

B. Use idempotent transaction references

Generate tx refs like:

UNIRIDE_DEP_{userId}_{timestamp}_{random}

Also add a unique index/check in your database logic:

txRef must never repeat
C. Use Firestore transactions

Two users depositing at the same time is okay.

But one user making multiple deposits quickly can cause race conditions if you use normal reads/writes.

Use Firestore transaction or increment operations.

Best:

Firestore transaction:
- Read wallet
- Read deposit
- If credited false
- Update wallet
- Update deposit
- Create ledger
D. Queue slow tasks

After wallet credit, optional tasks should go into a queue:

Send push notification
Send email
Analytics update
Admin dashboard update

Use:

Cloud Tasks
BullMQ + Redis
Firebase Cloud Functions queue
E. Rate-limit deposit actions

Limit per user/IP:

Initiate deposit: 5/minute
Verify deposit: 10/minute
Webhook: no normal user limit, but validate signature

This prevents abuse and accidental repeated clicks.

F. Add retry system

Sometimes verification may temporarily fail because of network/API issue.

Add:

payment_reconciliation_jobs

Every few minutes:

Find pending deposits older than 2 minutes
Verify from Flutterwave
If successful, credit wallet
If failed/abandoned, mark failed later

This gives production reliability.

10. Reconciliation and admin dashboard

You need an internal admin view for money.

Admin dashboard should show:

Total wallet balances
Total successful deposits
Pending deposits
Failed deposits
Flutterwave transaction ID
tx_ref
User
Amount
Date
Status
Credited true/false

Daily reconciliation:

Sum successful Flutterwave deposits
Compare with wallet credited deposits
Compare with Flutterwave dashboard collection balance/settlements

Flutterwave settlement docs explain that before settlement, collected funds can appear as collection balance, and later settle to either your bank account or Flutterwave wallet depending on your configuration.

This is important because:

User wallet balance = internal liability
Flutterwave/bank balance = actual money held

You must always know whether your app wallet balances match the money you actually collected.

11. Error handling rules
User pays, app closes before return

Webhook handles it.

User pays, webhook delayed

App calls verify immediately.

User pays, verify fails temporarily

Show:

Deposit pending. We’ll update your wallet once confirmed.

Then reconciliation job/webhook handles it.

Flutterwave says failed

Mark transaction failed.

Flutterwave says successful but amount is wrong

Do not credit automatically.

Mark:

status: review_required
Same webhook comes twice

Do nothing the second time because:

credited == true
12. Testing plan
Test mode

Use Flutterwave test keys first. Flutterwave says test and live modes are separate and test mode does not process real payments.

Test cases:

Successful card deposit
Failed payment
Cancelled payment
App closed after payment
Webhook arrives before app verify
App verify arrives before webhook
Duplicate webhook
Wrong amount
Wrong currency
Wrong tx_ref
Expired pending transaction
Multiple deposits at same time
Load testing

Before real launch:

100 concurrent deposit initiations
1000 wallet reads
Duplicate verification calls
Webhook burst simulation

You are not trying to stress Flutterwave. You are testing your backend consistency.

13. Deployment checklist
Backend
HTTPS enabled
Environment variables configured
Flutterwave live secret key added
Webhook URL live and publicly reachable
Rate limiting enabled
Request logging enabled
Error tracking enabled
Admin alerts enabled
Flutterwave dashboard
Live mode approved
KYC completed
Settlement bank/F4B wallet configured
Live API keys copied to backend only
Webhook URL configured
Webhook secret hash configured
Payment methods enabled
Test transactions completed
Live small transaction tested
Flutter app
Deposit screen complete
Amount validation complete
Payment link opens correctly
Deep link/app link works
Verify endpoint called after redirect
Wallet balance stream updates
Pending state handled
Failed state handled
14. Suggested build order
Phase 1 — Backend foundation
Create wallet model
Create wallet_transactions model
Create ledger model
Add Firebase Admin SDK
Add auth middleware
Add deposit initiate endpoint
Phase 2 — Flutterwave checkout
Create tx_ref
Create pending deposit
Call Flutterwave create payment
Return payment link to Flutter
Phase 3 — Flutter app deposit
Add amount input
Call initiate endpoint
Open payment link
Handle redirect/deep link
Call verify endpoint
Show status
Phase 4 — Verification
Implement verify by transaction_id
Validate status, tx_ref, amount, currency
Credit wallet in transaction
Make function idempotent
Phase 5 — Webhook backup
Add webhook route
Validate webhook secret
Call same confirmDeposit function
Handle duplicate webhook safely
Phase 6 — Production reliability
Add reconciliation job
Add admin dashboard
Add rate limiting
Add logs/alerts
Add pending deposit cleanup
Final recommended implementation

For UniRide, build the deposit system like this:

Flutterwave Standard hosted checkout
+
Backend-generated tx_ref
+
Pending deposit record
+
Immediate backend verification after redirect
+
Webhook backup
+
Firestore transaction wallet credit
+
Ledger history
+
Reconciliation job

That gives you the best balance of:

Fast user experience
Strong security
Scalability
Debuggability
Production readiness

The main principle is simple:

Flutterwave collects the money. Your backend confirms the money. Firestore displays the wallet. Flutter never credits the wallet directly.