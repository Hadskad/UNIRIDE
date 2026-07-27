const { asNonEmptyString, asNumber } = require("./flutterwaveClient");
const { WALLET_CURRENCY } = require("./walletStore");

const SUCCESSFUL_FLUTTERWAVE_STATUS = "successful";
const TERMINAL_FAILURE_STATUSES = new Set(["failed", "cancelled", "canceled"]);

class DepositConfirmationError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "DepositConfirmationError";
    this.code = code;
  }
}

function normalizeProviderStatus(value) {
  return asNonEmptyString(value)?.toLowerCase() ?? "pending";
}

function flutterwaveAmount(transaction) {
  return (
    asNumber(transaction?.charged_amount) ??
    asNumber(transaction?.amount)
  );
}

function flutterwaveTransactionId(transaction) {
  return asNumber(transaction?.id);
}

function canVerifyByTransactionId(transactionId) {
  const id = asNumber(transactionId);
  return id != null && id > 0;
}

function reviewRequired(reason) {
  return {
    ok: false,
    status: "review_required",
    reason,
  };
}

function validateSuccessfulFlutterwaveTransaction({ deposit, transaction }) {
  const providerTxRef = asNonEmptyString(transaction?.tx_ref);
  if (providerTxRef !== deposit.txRef) {
    return reviewRequired("Transaction reference mismatch.");
  }

  const providerCurrency = asNonEmptyString(transaction?.currency);
  if (providerCurrency !== WALLET_CURRENCY) {
    return reviewRequired("Currency mismatch.");
  }

  const paidAmount = flutterwaveAmount(transaction);
  if (paidAmount == null || paidAmount < Number(deposit.amount)) {
    return reviewRequired("Amount mismatch.");
  }

  return {
    ok: true,
    paidAmount,
    flutterwaveTransactionId: flutterwaveTransactionId(transaction),
  };
}

async function confirmDeposit({ wallets, flutterwave, txRef, transactionId, logger } = {}) {
  let cleanTxRef = asNonEmptyString(txRef);
  const cleanTransactionId = asNonEmptyString(transactionId);
  if (cleanTxRef == null && cleanTransactionId == null) {
    throw new DepositConfirmationError(
      "txRef or transactionId is required.",
      "wallet/deposit-reference-required"
    );
  }
  if (!wallets?.findDepositByTxRef) {
    throw new DepositConfirmationError(
      "Wallet store cannot load deposits.",
      "wallet/store-unavailable"
    );
  }
  if (!flutterwave?.verifyTransactionById || !flutterwave?.verifyTransactionByReference) {
    throw new DepositConfirmationError(
      "Payment verifier is not configured.",
      "wallet/flutterwave-unavailable"
    );
  }

  logger?.info?.({
    event: "wallet_deposit_verification_started",
    txRef: cleanTxRef,
    transactionId: cleanTransactionId,
    provider: "flutterwave",
  });

  let flutterwaveTransaction = null;
  if (cleanTxRef == null) {
    if (!canVerifyByTransactionId(cleanTransactionId)) {
      throw new DepositConfirmationError(
        "txRef is required when transactionId is not numeric.",
        "wallet/tx-ref-required"
      );
    }
    flutterwaveTransaction = await flutterwave.verifyTransactionById(cleanTransactionId);
    cleanTxRef = asNonEmptyString(flutterwaveTransaction?.tx_ref);
    if (cleanTxRef == null) {
      throw new DepositConfirmationError(
        "Flutterwave transaction reference is missing.",
        "wallet/provider-tx-ref-missing"
      );
    }
  }

  const deposit = await wallets.findDepositByTxRef(cleanTxRef);
  if (!deposit) {
    throw new DepositConfirmationError("Deposit not found.", "wallet/deposit-not-found");
  }

  if (deposit.credited === true || deposit.status === "successful") {
    logger?.info?.({
      event: "wallet_deposit_verification_succeeded",
      userId: deposit.userId,
      txId: deposit.txId,
      txRef: deposit.txRef,
      status: "successful",
      alreadyCredited: true,
    });
    return {
      status: "successful",
      deposit,
      alreadyCredited: true,
    };
  }

  flutterwaveTransaction =
    flutterwaveTransaction ??
    (cleanTransactionId && canVerifyByTransactionId(cleanTransactionId)
      ? await flutterwave.verifyTransactionById(cleanTransactionId)
      : await flutterwave.verifyTransactionByReference(cleanTxRef));

  if (!flutterwaveTransaction) {
    await wallets.recordDepositProviderVerification?.({
      txId: deposit.txId,
      providerStatus: "not_found",
    });
    logger?.info?.({
      event: "wallet_deposit_verification_pending",
      userId: deposit.userId,
      txId: deposit.txId,
      txRef: deposit.txRef,
      transactionId: cleanTransactionId,
      provider: "flutterwave",
    });
    return {
      status: "pending",
      deposit,
      message: "Payment is still being confirmed.",
    };
  }

  const providerStatus = normalizeProviderStatus(flutterwaveTransaction.status);
  const providerTransactionId = flutterwaveTransactionId(flutterwaveTransaction);
  await wallets.recordDepositProviderVerification?.({
    txId: deposit.txId,
    providerStatus,
    flutterwaveTransactionId: providerTransactionId,
    providerAmount: flutterwaveAmount(flutterwaveTransaction),
    providerCurrency: flutterwaveTransaction.currency,
    providerTxRef: flutterwaveTransaction.tx_ref,
  });

  if (providerStatus !== SUCCESSFUL_FLUTTERWAVE_STATUS) {
    const isTerminalFailure = TERMINAL_FAILURE_STATUSES.has(providerStatus);
    if (isTerminalFailure) {
      await wallets.updateDepositConfirmationStatus?.({
        txId: deposit.txId,
        status: "failed",
        flutterwaveTransactionId: providerTransactionId,
        failureReason: `Flutterwave status: ${providerStatus}.`,
      });
      logger?.warn?.({
        event: "wallet_deposit_verification_failed",
        userId: deposit.userId,
        txId: deposit.txId,
        txRef: deposit.txRef,
        status: providerStatus,
        flutterwaveTransactionId: providerTransactionId,
      });
    } else {
      logger?.info?.({
        event: "wallet_deposit_verification_pending",
        userId: deposit.userId,
        txId: deposit.txId,
        txRef: deposit.txRef,
        transactionId: cleanTransactionId,
        providerStatus,
        provider: "flutterwave",
      });
    }

    return {
      status: providerStatus || "pending",
      deposit,
      flutterwaveTransaction: flutterwaveTransaction,
      message: isTerminalFailure
        ? "Payment was not successful."
        : "Payment is still being confirmed.",
    };
  }

  const validation = validateSuccessfulFlutterwaveTransaction({
    deposit,
    transaction: flutterwaveTransaction,
  });

  if (!validation.ok) {
    await wallets.updateDepositConfirmationStatus?.({
      txId: deposit.txId,
      status: "review_required",
      flutterwaveTransactionId: providerTransactionId,
      failureReason: validation.reason,
    });
    logger?.warn?.({
      event: "wallet_deposit_review_required",
      txRef: cleanTxRef,
      reason: validation.reason,
      flutterwaveTransactionId: providerTransactionId,
    });

    return {
      status: "review_required",
      deposit,
      flutterwaveTransaction,
      reason: validation.reason,
    };
  }

  if (!wallets?.creditVerifiedDeposit) {
    throw new DepositConfirmationError(
      "Wallet store cannot credit deposits.",
      "wallet/credit-unavailable"
    );
  }

  const creditResult = await wallets.creditVerifiedDeposit({
    txId: deposit.txId,
    flutterwaveTransactionId: validation.flutterwaveTransactionId,
  });
  if (creditResult.alreadyCredited !== true) {
    logger?.info?.({
      event: "wallet_deposit_credited",
      userId: deposit.userId,
      txId: deposit.txId,
      txRef: deposit.txRef,
      amount: deposit.amount,
      grossAmount: creditResult.grossAmount ?? deposit.grossAmount ?? deposit.amount,
      commissionAmount: creditResult.commissionAmount ?? deposit.commissionAmount ?? null,
      creditedAmount: creditResult.creditedAmount ?? deposit.creditedAmount ?? null,
      currency: deposit.currency,
      walletBalance: creditResult.walletBalance,
      balanceBefore: creditResult.balanceBefore,
      balanceAfter: creditResult.balanceAfter,
      ledgerId: creditResult.ledgerId,
      flutterwaveTransactionId: validation.flutterwaveTransactionId,
    });
  }
  logger?.info?.({
    event: "wallet_deposit_verification_succeeded",
    userId: deposit.userId,
    txId: deposit.txId,
    txRef: deposit.txRef,
    status: "successful",
    alreadyCredited: creditResult.alreadyCredited === true,
    flutterwaveTransactionId: validation.flutterwaveTransactionId,
  });

  return {
    status: "successful",
    deposit,
    flutterwaveTransaction,
    flutterwaveTransactionId: validation.flutterwaveTransactionId,
    paidAmount: validation.paidAmount,
    walletBalance: creditResult.walletBalance,
    balanceBefore: creditResult.balanceBefore,
    balanceAfter: creditResult.balanceAfter,
    alreadyCredited: creditResult.alreadyCredited === true,
    ledgerId: creditResult.ledgerId,
  };
}

module.exports = {
  DepositConfirmationError,
  confirmDeposit,
  validateSuccessfulFlutterwaveTransaction,
};
