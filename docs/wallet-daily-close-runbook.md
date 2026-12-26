# Wallet daily close

Use the Firebase project for the release being closed. The command reads Firestore or records a verified accounting movement using the operator’s Firebase Admin credentials. Run it from a trusted operator workstation. Store source exports and the resulting report in the finance evidence store. Use evidence IDs in inputs and keep customer and bank details out of those inputs.

## Prepare the evidence

Close a completed Africa/Lagos business date. Collect the transaction detail and balance evidence from Flutterwave, including permanent accounts, native bank transfers, hosted deposits, automated payouts and any payout reversals. Collect the corresponding bank statement and identify DigiCamp’s operating-account movements. Use the book balance attributable to DigiCamp for accounts shared with other activity. Record verified opening bank float and subsequent treasury funding as separate movements, or establish an evidenced zero opening balance. Compare with the available settlement summaries and unresolved transfers before marking coverage.

For deposits, use the verified provider charge or transaction ID and the gross amount. For payouts and payout reversals, use the original transfer reference and the beneficiary amount. Use one unique reference per statement movement. Use individual fee lines only when the fee has yet to be recognized on its original posting.

The report JSON takes these fields. Every amount is an integer number of kobo, and the balances require an evidence reference even when the balance is zero.

| Field | Shape |
| --- | --- |
| businessDate | The same Lagos date passed to the report command |
| coverage | Array containing native, hosted and permanent after verifying each rail |
| funding | Array of objects with reference and amountKobo |
| payouts | Array of objects with reference and amountKobo |
| payoutReversals | Array of objects with reference and amountKobo |
| providerMovements | Array of objects with reference and amountKobo |
| bank | Array of objects with reference and amountKobo for matched bank movements |
| closingBalances | flutterwaveKobo, operatingBankKobo, providerEvidence, bankEvidence |
| carryForward | Optional array of kind, reference, owner, reason, and evidenceReference for a documented timing difference where one side is still missing |

## Record verified movements

Use one JSON object per movement. Include kind, businessDate, providerReference, evidenceReference and amountKobo. The supported kinds are settlement, treasury_funding, opening_bank_float, provider_fee and deduction. Use a unique opening reference as providerReference for opening bank float. Settlement, treasury funding and opening bank float require bankReference and bankEvidenceReference from a bank line independently verified to match the amount and direction. A deduction requires owner. Record the evidence date in Lagos rather than the date the operator typed in the entry. The journal also keeps the server commit timestamp.

~~~powershell
npm run wallet:close -- --project <confirmed-project> --evidence <movement.json> --apply-movement --operator <operator-id>
~~~

The command claims the provider reference and the bank reference in the same commit as the posting. An identical retry returns the existing record. Investigate differing evidence for a claimed reference before applying further entries. A deduction posts to the exception account and opens a review case. To resolve that case after obtaining verified evidence, supply a JSON object with caseId, businessDate, evidenceReference and resolution. Use provider_recovered for restored provider funds or verified_expense for a confirmed expense.

~~~powershell
npm run wallet:close -- --project <confirmed-project> --evidence <resolution.json> --resolve-case --operator <operator-id>
~~~

These commands change clearing, bank or exception accounts only. Any verified user balance adjustment must follow the applicable wallet event and have a separate posting linked to the case.

## Run and retain the close

Preview from the server directory:

~~~powershell
npm run wallet:close -- --project <confirmed-project> --date YYYY-MM-DD --evidence <close.json>
~~~

Review the available, held and fractional liability totals, the independent closing balance matches, pending payouts, deductions, and late adjustments. The first close establishes the opening history. Each following close must use the next Lagos date and processes new commits and outstanding records. A posting entered after the previous preview for an already closed date appears as a traceable adjustment. Future-dated items remain outstanding until their business date.

After review, use the preview's exact values for `previewId` and `asOf`, and submit the same evidence file:

~~~powershell
npm run wallet:close -- --project <confirmed-project> --date YYYY-MM-DD --evidence <close.json> --commit --preview-id <previewId> --as-of '[<seconds>,<nanoseconds>]' --operator <operator-id>
~~~

The command recomputes the reviewed preview at the same commit cutoff and advances the checkpoint only if it matches and the previous close still applies. Identical submissions return the committed close. An explicitly submitted unbalanced preview records discrepancies in `wallet_close_cases` and leaves the checkpoint in place. Exit 2 means unmatched evidence or closing balances require investigation. A documented timing difference can be carried forward if only one side is missing. Different amounts for two known sides, missing rail coverage, and mismatched closing balances must be resolved. Exit 1 means validation or execution failed.

Retain the exact evidence, reviewed preview and committed close ID in the finance evidence store. The canonical source references, adjustment manifest, and outstanding records are keyed by the committed preview ID. Follow up if a close cannot run or a case misses the next daily review.

## Provider rounding differences

Funding journals retain `normalization` with policy `ngn_half_up_v1`, the exact reported decimal strings, normalized kobo and signed differences. Payout completion and reversal journals retain the corresponding `amountNormalization`. A positive difference means the normalized amount exceeds the provider decimal. The close reports period and cumulative clearing differences, explicit adjustments and the remaining `rounding.residualNgn`. These are exact decimal strings and must not be converted to floating-point numbers for accounting.

The close carries a sub-kobo residual forward. It does not change user balances or automatically post a balancing entry. Confirm the provider's statement precision and settlement policy with independent evidence. If that evidence establishes a whole-kobo difference in closing clearing, review a close preview before submitting an adjustment. The preview must have exactly one finding, the clearing closing balance mismatch. Transaction matches, rail coverage, bank balances and unresolved cases must otherwise be correct.

Prepare an adjustment JSON object with `businessDate`, `providerReference`, `evidenceReference`, signed integer `deltaKobo`, the reviewed `previewId`, its exact `asOf` pair, and `closeEvidence` containing the complete evidence object used for that preview. `deltaKobo` is the evidenced clearing balance minus the ledger clearing balance. Use one stable evidence reference per adjustment. The command checks the direction and amount against the recorded residual and the reviewed preview. The operator remains responsible for verifying that the statement discrepancy is caused by rounding.

~~~powershell
npm run wallet:close -- --project <confirmed-project> --evidence <rounding-adjustment.json> --apply-rounding --operator <operator-id>
~~~

The adjustment posts between Flutterwave clearing and dedicated currency rounding gain or loss accounts. It claims both the evidence and reviewed preview atomically. A shared revision in `wallet_close_rounding_state/current` also prevents separately reviewed previews from consuming the same residual. Preview preparation reads that revision and the prior close in one consistent transaction. Adjustments and close commits compare the revision again before writing. An identical retry returns the original entry. A second adjustment from stale evidence is rejected, even if it has a different preview ID. Generate a new preview after the adjustment and verify its residual and closing balances before committing the close. Include the rounding state and claims in a consistent database restore. Unexplained differences remain reconciliation cases. Never use this action to disguise a missing charge, fee or settlement.

