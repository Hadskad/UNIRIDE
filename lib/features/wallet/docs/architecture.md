Final architecture for UniRide deposit


Flutter App
  ↓
POST /wallet/deposit/initiate
  ↓
Backend
  - create pending deposit
  - create Flutterwave payment link
  - return link
  ↓
Flutter App
  - open Flutterwave checkout
  ↓
Flutterwave
  - user pays
  - redirects back
  ↓
Flutter App
  ↓
POST /wallet/deposit/verify
  ↓
Backend
  - verify with Flutterwave
  - credit wallet
  ↓
Firestore/API
  - wallet balance updates
  

Webhook backup:

Flutterwave webhook
  ↓
Backend verifies
  ↓
If not already credited, credit wallet