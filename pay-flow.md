Admin clicks Pay

1. A confirmation box shows:

Driver
Current wallet balance
Bank details
Amount to pay

The amount should default to the driver’s full wallet balance.

2. Admin transfers manually through Flutterwave

After completing the transfer, the admin enters:

Flutterwave transfer reference

Then clicks Confirm payout.

3. Backend deducts the wallet

The backend should perform these together:

Create the payout record
Deduct the amount from the driver’s wallet
Record the balance before and after
Mark the payout as completed

Example:

Balance before: ₦4,500
Payout: ₦4,500
Balance after: ₦0

This should be one protected database operation so that the payout cannot be recorded without deducting the wallet.

4. The wallet balance must be checked again when Confirm payout is clicked.

For example, if the page showed ₦4,500 but the driver received another payment before the payout was confirmed, only the original ₦4,500 should be deducted. The new money remains for the next payout.

Also, prevent the same payout confirmation from being submitted twice.