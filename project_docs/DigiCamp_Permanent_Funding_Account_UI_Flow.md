# DigiCamp — Permanent Funding Account UI Flow

**Objective:** Make repeat funding as simple as possible: **set up once, then copy, transfer, and you're done.**

Once the permanent funding account is activated, users should be able to reuse the same account details whenever they want to fund their DigiCamp Wallet. They should not have to generate a new account or restart an activation process for subsequent deposits.

## Complete flow

```text
My Wallet
    ↓
Top Up → Choose Funding Method
    ↓
Permanent Funding Account
    ├── First-time user → Activate Funding Account form
    │                      ↓
    │                  Generating Your Account (loading state)
    │                      ↓
    │                  Funding Account Details
    │
    ├── Activated user → Existing Funding Account Details
    │
    ├── Activation pending → Existing activation status
    │
    └── Account suspended → Account unavailable + recovery instructions

User transfers money from their banking app
    ↓
DigiCamp backend independently verifies the deposit
    ↓
Wallet is credited exactly once
    ↓
Wallet balance and transaction history update
```

---

## 1. My Wallet — Existing screen, enhanced

**Work required:** Modify existing screen.

This is the current DigiCamp Wallet screen.

### Before activation

Keep the current layout unchanged. The user taps **Top Up** to access funding methods.

### After activation

Add a compact **Permanent Funding Account** card immediately below the blue available-balance card, before the **Scan-to-Pay** section.

**Illustrative card:**

> **Your Funding Account**  →  
>
> Account number: **123456789**  [Copy button]
> Account Name: **Account Name**
> Bank Name: **Bank name**


*The real account number, bank and account name must come from Flutterwave; example details are placeholders.*

### Why this matters

Users can find and copy their funding account without tapping **Top Up** or navigating another screen.

**Design requirement:** Keep the card compact. It must not push DigiCamp's important **Scan-to-Pay** action unnecessarily far down the Wallet page.

---

## 2. Choose Funding Method — Existing bottom sheet

**Work required:** Minor change to existing bottom sheet.

Keep the two funding options:

### One-Time Bank Transfer



### Permanent Funding Account



### Routing when Permanent Funding Account is selected

| Account status | Next action |
|---|---|
| **Not activated** | Open the activation form. |
| **Already activated** | Open the existing Funding Account Details screen immediately. |
| **Activation pending** | Show the status of the existing activation. |
| **Suspended** | Show a clear account-unavailable message and recovery instructions. |

**Important:** Never require a returning, already-activated user to complete the activation form again.

---

## 3. Activate Funding Account — New screen

**Work required:** Build one new screen.

This screen appears **only for users who have not yet activated** a Permanent Funding Account.

### Screen content

**Header:** Activate Funding Account

**Title:** Set up once. Transfer anytime.

**Subtitle:** Complete a quick verification to get your permanent DigiCamp funding account.

**Form fields:**

1. **Full name** — Pre-filled from the DigiCamp profile where available.
2. **Email address** — Enter an email address if one is not already available.
3. **Verify using** — **NIN** is the supported verification method.
4. **NIN number** — Enter the 11-digit NIN.

**Privacy reassurance:**

> Your information is used for Permanent account creation and is handled securely.

**Primary CTA:** Create My Funding Account

### Provider requirements

Flutterwave's NGN permanent virtual-account documentation requires customer information including an email and an accepted identity credential. DigiCamp's new-account UI uses NIN only. The backend retains BVN compatibility for previously released app versions and existing account lifecycles. Name and phone information may also be required or supported by the provider integration. You must confirm the current exact request schema and use existing, verified profile data where appropriate instead of asking for the same details twice.

### Critical implementation details

- Request only missing or required information.
- Never store raw NIN in ordinary Firestore user documents, local caches, analytics, or application logs. The same protection remains mandatory for legacy BVN traffic.
- Submit sensitive information securely through the backend to the authorized provider.
- Prevent duplicate account-provisioning requests.

---

## 4. Generating Your Account — Loading state

**Work required:** Build a UI state within the activation flow, **not a separate full-page screen**.

After the user taps **Create My Funding Account**, replace the form contents with a clean progress state.

### Screen content

**Title:** Setting up your account

**Body:**

> We're creating your permanent funding account. You won't need to do this again.

**Progress text:** Checking account status...

### Recovery behavior

- If connectivity drops or the app closes during provisioning, the backend must recover the **same account-creation request**.
- The UI must not create a second account merely because the first request timed out.
- If activation remains pending, users may safely return to their Wallet and check again later.

---

## 5. Funding Account Details — New screen

**Work required:** Build one new screen. **This is the most important screen for repeat funding.**

The screen serves two purposes:

- **First activation:** Show the newly generated account.
- **All future visits:** Show the same account details immediately, without repeating the setup process.

### Screen content

**Header:** Permanent Funding Account

**Status:** Your funding account is ready

**Primary details:**

> **Account number**
>
> **123456789**
>
> **Copy Account Number**
>
> **Bank name**  
> Your assigned bank
>
> **Account name**  
> Name provided by Flutterwave

**Secondary actions:**

- **Copy All Details**
- **Share Account Details**

**One-time convenience tip:**

> **Make your next deposit easier**
>
> You can save this account as a beneficiary in your banking app, for easier topup next time.

**Supporting message:**

>Your wallet updates automatically after payment verification.

*All bank and account details above are illustrative. The app must display the actual provider-assigned details.*

### UX requirements

- Make the account number the largest, most prominent detail.
- Copy the account number with a **single tap**.
- Keep bank name and account name easy to identify.
- **Copy All Details** copies the bank name, account number, and account name together.
- **Share Details** invokes the phone's native share functionality.
- **Do not** request a deposit amount.
- **Do not** display an expiry timer for an active permanent account.
- **Do not** require the user to tap **I've Paid**.


**Core outcome:** Repeat funding requires no DigiCamp payment initiation. Users can transfer directly to their saved beneficiary in their banking app.

---

## 6. Deposit Confirmation — Reuse existing Wallet UI

**Work required:** Enhance existing wallet UI; **no new confirmation screen is necessary**.

When the user transfers to their permanent account, the backend processes the incoming payment independently of the app session.

After Flutterwave confirms the transaction, DigiCamp must verify it, identify it uniquely, and credit the wallet **exactly once**. The new balance and successful top-up entry appear in the Wallet.

### If the app is open

Show a small native success notification:

> **₦5,000 added successfully**
>
> Your DigiCamp wallet has been credited.

Only show this message **after the wallet ledger credit has succeeded**.

### If the app is closed or offline

- Continue processing the deposit on the backend.
- Show the updated wallet balance once the app reconnects.


---

## Final screen inventory

| # | Screen / component | Work required | When shown |
|---|---|---|---|
| 1 | **My Wallet** | Modify existing | Every Wallet visit |
| 2 | **Funding Method Sheet** | Minor modification | User taps Top Up |
| 3 | **Activation Form** | Build new | First-time users only |
| 4 | **Account Generation State** | Build as UI state | During first setup |
| 5 | **Funding Account Details** | Build new | After setup and on repeat visits |
| 6 | **Deposit Confirmation** | Enhance existing UI | After verified wallet credit |

### Additional states — no extra screens required

Handle the following through clear status messages and recovery paths:

- Verification failure.
- Provisioning unavailable.
- Poor connectivity.
- Interrupted activation.
- Suspended or deactivated funding account.

After successful account assignment, securely cache the approved account details for quick access. If the app is offline, show previously saved details. 

---

## Final architecture decision

**Two new screens:**

1. Activate Funding Account.
2. Permanent Funding Account Details.

**Two existing interfaces enhanced:**

1. My Wallet.
2. Choose Funding Method.

Everything else is a loading state, status notification, or backend process.

### Ultimate repeat-funding experience

**First time:** DigiCamp → Activate account → Save account as beneficiary in banking app → Transfer.

**Every time afterward:** Banking app → Saved DigiCamp beneficiary → Enter amount → Transfer.

DigiCamp verifies the payment and updates the wallet without requiring a new checkout or account-generation request.

> **Set up once. Save once. Transfer anytime.**

*Implementation note: Provider-specific fields, identity verification requirements, supported amounts, and account status rules should be confirmed against the current Flutterwave integration documentation before coding. This flow specifies the intended user experience, not an assurance of immediate bank-transfer settlement.*
