This plan below is only for Permanent Driver QR payment.

1. Goal of Permanent Driver QR

Driver opens Receive Payment screen and shows a permanent QR code.

Student scans it and sees:

Pay Abba Musa
Yellow Keke
Amount: ₦____
[Pay Now]

Student enters amount, confirms with PIN/biometric, then backend does:

Student wallet -₦300
Driver wallet +₦300

Driver receives instant confirmation.

No Flutterwave call is needed here because this is internal wallet transfer.

2. Permanent QR payload

The QR should be simple.

Use this:

uniride://pay/driver/DRIVER_UID

Example:

uniride://pay/driver/abc123driverid

Do not put these inside the QR:

amount
wallet balance
phone number
account number
secret token
driver bank details

The QR should only identify the driver. The backend will fetch the safe driver profile.

3. Full lifecycle
Driver opens Receive Payment screen
↓
App loads driver QR payload
↓
QR code is displayed
↓
Student scans QR
↓
Student app extracts driverId
↓
Student app calls backend to fetch driver payment profile
↓
Student sees driver name/photo/vehicle
↓
Student enters amount
↓
Student confirms with wallet PIN/biometric
↓
Backend validates everything
↓
Backend deducts student wallet
↓
Backend credits driver wallet
↓
Backend creates transaction records
↓
Driver screen updates in real-time
4. Database structure
wallets/{userId}
{
  userId: "uid_123",
  role: "student", // student or driver
  currency: "NGN",
  availableBalance: 1500,
  pendingBalance: 0,
  updatedAt: serverTimestamp()
}
driver_payment_profiles/{driverId}

This is the safe public profile shown after scanning.

{
  driverId: "driver_456",
  displayName: "Abba Musa",
  photoUrl: "https://...",
  vehicleLabel: "Yellow Keke",
  plateNumberLast4: "2456",
  isActive: true,
  canReceivePayment: true,
  updatedAt: serverTimestamp()
}

Do not expose private data here.

Avoid:

driver phone number
bank account
full legal details
wallet balance
wallet_transactions/{txId}
{
  txId: "wtx_abc123",
  type: "permanent_qr_payment",

  fromUserId: "student_123",
  toUserId: "driver_456",

  amount: 300,
  currency: "NGN",

  commissionAmount: 0,
  driverAmount: 300,

  status: "successful",
  source: "driver_permanent_qr",

  createdAt: serverTimestamp()
}

If you take commission later:

{
  amount: 300,
  commissionAmount: 30,
  driverAmount: 270
}
wallet_ledger/{ledgerId}

Create ledger entries for audit.

For student:

{
  userId: "student_123",
  transactionId: "wtx_abc123",
  direction: "debit",
  type: "qr_payment_sent",
  amount: 300,
  balanceBefore: 1500,
  balanceAfter: 1200,
  createdAt: serverTimestamp()
}

For driver:

{
  userId: "driver_456",
  transactionId: "wtx_abc123",
  direction: "credit",
  type: "qr_payment_received",
  amount: 300,
  balanceBefore: 500,
  balanceAfter: 800,
  createdAt: serverTimestamp()
}

If commission exists, add UniRide revenue ledger too.

5. Backend endpoints
A. Get driver payment profile
GET /payments/driver-profile/:driverId

Used after QR scan.

Backend checks:

Does driver exist?
Is driver approved?
Can driver receive payments?
Is driver account active?

Response:

{
  "driverId": "driver_456",
  "displayName": "Abba Musa",
  "photoUrl": "https://...",
  "vehicleLabel": "Yellow Keke",
  "plateNumberLast4": "2456",
  "canReceivePayment": true
}
B. Pay driver
POST /wallet/pay-driver

Request:

{
  "driverId": "driver_456",
  "amount": 300,
  "clientRequestId": "unique-id-from-app"
}

Backend gets student ID from Firebase Auth token.

Never trust fromUserId from Flutter.

6. Payment validation rules

Before moving money, backend must check:

Student is authenticated
Student wallet exists
Driver exists
Driver can receive payment
Student is not paying himself
Amount is valid
Amount is within limits
Student has enough balance
clientRequestId has not been used before

Recommended limits for MVP:

Minimum QR payment: ₦50
Maximum QR payment: ₦5,000 or ₦10,000

This prevents mistakes and abuse.

7. Fast and safe payment transaction

The actual wallet movement must happen inside one database transaction.

Pseudo flow:

Start database transaction

Read student wallet
Read driver wallet
Read driver payment profile
Check balance
Check driver canReceivePayment
Check clientRequestId is unused

Create wallet transaction
Debit student wallet
Credit driver wallet
Create student ledger entry
Create driver ledger entry
Save idempotency record

Commit transaction

If anything fails, nothing should be deducted.

8. Idempotency: very important

This prevents double payment if the user taps Pay twice or network retries.

The app sends:

clientRequestId

Example:

qrpay_student123_20260528_random123

Backend stores it:

payment_idempotency/{studentId_clientRequestId}
{
  userId: "student_123",
  clientRequestId: "qrpay_...",
  transactionId: "wtx_abc123",
  createdAt: serverTimestamp()
}

Before processing payment, backend checks:

Has this clientRequestId been used before?

If yes, return the previous result instead of charging again.

9. Real-time driver confirmation

Driver Receive Payment screen should listen to recent received payments.

Example:

wallet_transactions
where toUserId == driverId
where source == driver_permanent_qr
orderBy createdAt desc
limit 5

When payment succeeds, driver screen instantly shows:

Payment received
₦300 from Student

You can also send push notification:

You received ₦300

But the driver should trust the app update, not screenshots.

10. Student confirmation screen

After scanning QR, show a serious confirmation screen:

Pay Driver

Driver: Abba Musa
Vehicle: Yellow Keke
Plate: ****2456

Amount: ₦____

[Pay Now]

Before final payment:

Confirm payment of ₦300 to Abba Musa?

Then require:

Wallet PIN

or biometric.

For MVP, use a 4-digit wallet PIN.

11. Speed optimization

To make it feel lightning fast:

A. Keep QR static

Driver QR does not need to be generated from backend every time.

You can generate it locally from:

uniride://pay/driver/{driverId}

This makes the Receive screen load instantly.

B. Cache driver payment profile briefly

After scanning, fetch the driver profile from backend.

You can cache it for maybe:

30 seconds to 2 minutes

But still check driver status again during final payment.

Why?

Because a driver may be suspended after the profile was fetched.

C. Use Firestore transaction/server SDK

Do the debit and credit in one backend transaction.

No Flutterwave delay.
No webhook delay.
No checkout delay.

This should be very fast.

D. Use real-time listeners

Student wallet screen listens to wallet balance.

Driver receive screen listens to incoming wallet transactions.

So after backend commits, both sides update immediately.

12. Security rules

Firestore rules should allow users to read only their own wallet data.

Example:

match /wallets/{userId} {
  allow read: if request.auth != null && request.auth.uid == userId;
  allow write: if false;
}

match /wallet_transactions/{txId} {
  allow read: if request.auth != null &&
    (
      resource.data.fromUserId == request.auth.uid ||
      resource.data.toUserId == request.auth.uid
    );
  allow write: if false;
}

All wallet writes must come from backend Admin SDK only.

13. Fraud prevention
Fake QR

A fake QR cannot steal money if backend validates driver status.

If QR contains an unknown driver ID:

Invalid driver QR
Wrong driver

Show driver identity before payment:

name
photo
vehicle
plate last 4

Student must confirm.

Fake screenshot

Driver must only trust:

Payment received inside driver app

Not student screenshot.

Double tap

Blocked by:

clientRequestId idempotency
Student insufficient balance

Show:

Insufficient wallet balance
[Top up wallet]
Suspended driver

Backend blocks:

canReceivePayment == false
14. Commission support

For now, you may set commission to zero.

Later:

Payment amount: ₦300
Commission: ₦30
Driver receives: ₦270
UniRide receives: ₦30

Backend transaction becomes:

Student wallet -₦300
Driver wallet +₦270
UniRide revenue wallet +₦30

Do not deduct commission on the frontend.
Do it only in backend.

15. Recommended implementation order
Phase 1: Driver QR display

Build driver Receive screen:

Show QR code
Show driver name
Show instruction: “Ask student to scan this QR to pay you”

QR content:

uniride://pay/driver/{driverId}
Phase 2: Student QR scanner

Build scanner screen:

Scan QR
Parse driverId
Call backend to fetch driver profile
Navigate to Pay Driver screen

Validate QR format:

Must start with uniride://pay/driver/
Phase 3: Pay Driver screen

Build:

Driver info card
Amount input
Wallet balance
Pay button

Validation:

Amount must be number
Amount must be >= minimum
Amount must be <= maximum
Amount must be <= wallet balance

Still validate again on backend.

Phase 4: Backend payment endpoint

Implement:

POST /wallet/pay-driver

With:

Auth check
Driver check
Amount check
Balance check
Idempotency check
Database transaction
Ledger creation
Phase 5: Real-time update

Driver Receive screen listens to latest incoming payments.

Student wallet balance updates after payment.

Phase 6: Wallet PIN

Before payment, student enters 4-digit PIN.

Backend should store only hashed PIN, not plain PIN.

Flow:

Student enters PIN
App sends PIN over HTTPS
Backend verifies hash
If correct, process payment

Later, add biometric to unlock the PIN locally.

16. Final permanent QR architecture
Driver Receive Screen
  ↓
Displays permanent QR:
uniride://pay/driver/{driverId}

Student Scanner
  ↓
Reads driverId

Backend
  ↓
Returns safe driver profile

Student Pay Screen
  ↓
User enters amount and confirms

Backend
  ↓
Validates everything
Moves money in one transaction
Creates ledger records

Driver App
  ↓
Receives real-time payment confirmation

This is the best design for:

max speed
high safety
simple implementation
scalability
clean wallet history
future commission support

The main rule:

The QR identifies the driver. The backend validates the payment. The backend moves the money. The app only displays the result.