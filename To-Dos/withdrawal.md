Fly.io is a cloud application hosting / compute platform.

Its core compute primitive is called a Fly Machine. Fly officially describes Machines as fast-launching virtual machines exposed through a REST API.

So instead of us managing:

Physical server
Linux
Networking
Public IP
VM
Deployment infrastructure
...

Fly abstracts most of that.

We deploy our application as a container, and Fly runs it inside a lightweight VM called a Machine.

For our purposes:

Fly App
    │
    └── Fly Machine
            │
            └── DigiCamp Withdrawal Service

We can choose where that Machine runs. Fly currently has a region in:

Johannesburg, South Africa — jnb.

That is where I recommend putting this service.

2. How does Fly work?
Layman version

Normally, when a driver taps:

Withdraw ₦5,000

DigiCamp's backend eventually needs to tell Flutterwave:

"Send ₦5,000 to this driver's bank account."

At the moment, that request would come directly from Render:

DigiCamp
   ↓
Render
   ↓
Flutterwave

The problem is Flutterwave asks us to whitelist the server IP that makes transfer requests. Flutterwave explicitly lists IP whitelisting as a prerequisite for bank-account transfers.

Render doesn't cheaply give us one fixed outbound IP.

So we introduce Fly:

DigiCamp
     ↓
Render
     ↓
Fly
     ↓
Flutterwave

Fly gets one permanent outbound IP, for example:

154.XX.XX.91

We put:

154.XX.XX.91

into Flutterwave's IP whitelist.

Now whenever Flutterwave receives:

POST /transfers

the request appears to come from:

154.XX.XX.91

Flutterwave checks:

Is 154.XX.XX.91 whitelisted?


YES ✅

and processes the request.

Technical version

We create a small Fly App, something like:

digicamp-payout-service

running one small Fly Machine in:

jnb — Johannesburg

Then we allocate an app-scoped static egress IP:

fly ips allocate-egress --app digicamp-payout-service -r jnb

Fly allocates both a static IPv4 and IPv6 address. The IPv4 costs $3.60/month; IPv6 comes alongside it without a separate charge.

More importantly, Fly says that this IP:

is app-scoped,
can be used by the Machines in that region,
persists across deployments,
persists if Machines are recreated,
and is only released when we explicitly release it.

That persistence is exactly what we need for Flutterwave.

So:

                    HTTPS
Render API ─────────────────────► Fly API


                                   │
                                   │ Static egress:
                                   │ 154.xx.xx.xx
                                   ▼


                               Flutterwave

Flutterwave doesn't care that the request originally began on Render.

The HTTP connection to Flutterwave originated from Fly.

Therefore Flutterwave sees:

Source IP = Fly static egress IP
3. Why does Fly solve our problem?

The issue isn't really:

"DigiCamp needs another hosting provider."

It is:

"One specific DigiCamp operation needs to originate from a predictable IP."

Flutterwave states that transfer API calls should originate from whitelisted server IP addresses.

Render's inexpensive hosting doesn't give us the static outbound identity we need.

Fly does.

And Fly's documentation specifically identifies payment providers that require IP allowlisting as a use case for static egress IPs.

So we're exploiting one very specific Fly feature:

Static outbound identity

Without static egress:

Fly → Flutterwave


Today:
IP 20.30.40.10


Tomorrow:
IP 81.21.11.54


❌

With Fly static egress:

Fly → Flutterwave


Today:
154.70.XX.XX


Tomorrow:
154.70.XX.XX


Next deployment:
154.70.XX.XX


Next month:
154.70.XX.XX


✅

Unless we explicitly release the IP.

That's the entire reason Fly enters DigiCamp's architecture.

4. Exactly how are we using Fly for DigiCamp driver withdrawals?

This part is important:

We are NOT moving DigiCamp to Fly.

Render remains the main backend.

So Render continues to handle:

Authentication
Users
Drivers
Wallets
Balances
Scan-to-Pay
Database
Admin dashboard
Business logic
Withdrawal validation

Fly gets one tiny responsibility:

Communicate with Flutterwave for operations that require the whitelisted IP.

Full withdrawal flow

Suppose Driver Musa has:

₦8,000 DigiCamp balance

and requests:

Withdraw ₦5,000

Step 1 — Driver requests withdrawal
Driver App
     │
     │ Withdraw ₦5,000
     ▼
DigiCamp Render API

Nothing changes in the mobile app.

The app does not communicate directly with Fly.

Step 2 — Render validates everything

Render checks:

Is driver authenticated? ✅


Is driver account active? ✅


Wallet balance = ₦8,000


Withdrawal = ₦5,000


Sufficient balance? ✅


Bank details valid? ✅


Duplicate request? ❌

This is important.

Fly should not be deciding whether Musa is allowed to withdraw money.

Your DigiCamp backend remains the authority.

Step 3 — Render sends an internal payout instruction to Fly

Something conceptually like:

POST https://digicamp-payout.fly.dev/payout

with:

{
  "amount": 5000,
  "bank": "GTBank",
  "accountNumber": "0123456789",
  "reference": "WD-928391"
}

And this endpoint will not simply trust anybody who calls it.

Render and Fly will share an internal authentication secret/signature.

So:

Internet attacker
     │
     ├────► Fly payout endpoint
     │
     └──── ❌ Unauthorized




DigiCamp Render API
     │
     └────► Fly payout endpoint
                 ✅ Authorized
Step 4 — Fly talks to Flutterwave

This is where the magic happens.

Fly
 │
 │ Source IP:
 │ 154.xx.xx.xx
 │
 ▼
Flutterwave Transfer API

Flutterwave has:

Allowed IPs


154.xx.xx.xx ✅

Flutterwave therefore accepts the request.

Step 5 — Flutterwave pays driver's bank
Flutterwave
     ↓
Driver's bank account
Step 6 — DigiCamp confirms payout state

Flutterwave's documented transfer process includes both initiating and verifying payouts.

Verification requests that fall under the protected transfer operation can likewise go through the Fly service.

Meanwhile, Flutterwave webhooks can still hit the main DigiCamp backend.

So eventually:

Flutterwave
      │
      │ payout success
      ▼
Render
      │
      ▼
DigiCamp Database


Withdrawal:
₦5,000
SUCCESS ✅
So the architecture becomes extremely simple
                         DigiCamp App
                              │
                              ▼
                     ┌────────────────┐
                     │     Render     │
                     │                │
                     │ Main DigiCamp  │
                     │ API            │
                     └───────┬────────┘
                             │
                    Withdrawal only
                             │
                             ▼
                     ┌────────────────┐
                     │      Fly       │
                     │                │
                     │ Tiny payout    │
                     │ service        │
                     └───────┬────────┘
                             │
                      STATIC EGRESS IP
                             │
                             ▼
                     ┌────────────────┐
                     │  Flutterwave   │
                     └───────┬────────┘
                             │
                             ▼
                       Driver's Bank

That's it.

Fly isn't becoming another major component of DigiCamp.

I would actually think of it as:

DigiCamp's secure withdrawal gateway
