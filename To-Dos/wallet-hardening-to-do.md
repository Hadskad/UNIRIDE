Critical Risks


Anyone can self-provision as a payout-capable driver. The user selects appRole: rider, may submit an unverified phone number, and receives a signed rider claim ([profileInput.js (line 20)](C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/functions/src/profileInput.js:20), [userProfileClaims.js (line 74)](C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/functions/src/userProfileClaims.js:74)). Generating a payment profile automatically sets isActive and canReceivePayment to true ([walletStore.js (line 2183)](C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/walletStore.js:2183)). There is no KYC, vehicle approval, risk approval, or verified identity gate.



A privileged fake balance is immediately cashable. Client Firestore writes are correctly denied ([firestore.rules (line 130)](C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/firestore.rules:130)), so a modified Flutter UI alone cannot create spendable money. However, withdrawal trusts the mutable wallet.availableBalance field without replaying the ledger or validating funding provenance ([walletStore.js (line 2717)](C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/walletStore.js:2717)). A leaked Firebase service account, backend RCE, malicious insider, or server bug can insert a fake balance and then use the normal withdrawal API to drain real Flutterwave funds.

Flutterwave transfer credentials are a direct dashboard-drain credential. The OAuth client ID/secret can initiate transfers independently of UniRide’s wallet controls ([flutterwaveClient.js (line 331)](C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/flutterwaveClient.js:331)). They are provisioned to both the API and worker, increasing exposure ([render.production.yaml (line 62)](C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/render.production.yaml:62)). If stolen, app PINs, wallet balances, daily limits, and Firebase authorization become irrelevant. Flutterwave requires transfer-origin IP whitelisting; whether it is enabled cannot be confirmed: transfer requirements.



Bank changes lack step-up authentication. Bank create/delete routes require a rider token but no wallet PIN, recent authentication, OTP, revocation check, notification, or cooling period ([server.js (line 592)](C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/server.js:592)). A stolen token can add an attacker-controlled beneficiary. If no PIN exists yet, the same token can set the initial PIN.





Provider settlement reconciliation is not implemented. A provider_settlements collection exists but has no ingestion or reconciliation logic ([walletStore.js (line 925)](C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/walletStore.js:925)). The admin summary only totals available balances and omits pending withdrawal liabilities ([walletStore.js (line 1519)](C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/walletStore.js:1519)). It cannot detect insolvency against actual Flutterwave collection/payout balances.

Accounting is incomplete. Deposits and QR payments update wallet fields and ledger rows but do not post comprehensive double-entry journals. Legacy withdrawals also skip journals. The ledger and balance live in the same Firestore trust domain and are not tamper-evident or independently enforced.





Account deletion does not protect financial investigations. Users can delete accounts with nonzero balances, pending withdrawals, recent deposits, or unresolved disputes. Identity data is erased while wallet and payout records remain, weakening fraud attribution and recovery.

Production dependencies currently have known vulnerabilities. npm audit --omit=dev reported 25 advisories: 2 critical, 9 high, 13 moderate, and 1 low. The critical chains include protobufjs arbitrary code execution and websocket-driver message corruption. Reachability was not established, but this is unacceptable for a process holding Firebase and Flutterwave credentials.






Balance never more than should be is false today because there is no implemented chargeback/refund/dispute state machine. Already-credited deposits short-circuit later verification in [walletDepositConfirmation.js (line 118)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/walletDepositConfirmation.js:118), and the repo’s own hardening note explicitly calls out missing chargeback/refund handling in [wallet-hardening-to-do.md (line 26)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/To-Dos/wallet-hardening-to-do.md:26). A post-settlement reversal can leave app balances overstated and withdrawable.

Balance never less than or more than should be is also not formally guaranteed because the app reads the mutable wallets/{userId} snapshot directly in [wallet_read_model_service.dart (line 363)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/lib/services/wallet_read_model_service.dart:363), while write paths mutate that snapshot imperatively in [walletStore.js (line 1999)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/walletStore.js:1999) and [walletStore.js (line 4133)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/walletStore.js:4133). The repo still only has a plan, not an implementation, for ledger-first wallet reconciliation in [Wallet Balance Reconcillation Plan.md (line 5)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/To-Dos/Wallet Balance Reconcillation Plan.md:5) and [Wallet Balance Reconcillation Plan.md (line 66)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/To-Dos/Wallet Balance Reconcillation Plan.md:66).

"1. Confirm that the worker withdrawal reconciliation is idempotent, doesn't return funds successfully withdrawn, and correctly returns funds when withdrawal explicitly failed."

Transaction history is decent for UX, but not canonical enough for “perfect” financial history at scale. The client merges separate Firestore queries for deposits, QR payments, and withdrawals in [wallet_read_model_service.dart (line 483)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/lib/services/wallet_read_model_service.dart:483) through [wallet_read_model_service.dart (line 580)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/lib/services/wallet_read_model_service.dart:580). That gives good app behavior, but not a single authoritative snapshot boundary across collections under concurrent writes.