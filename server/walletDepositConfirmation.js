const { asNonEmptyString, asNumber } = require("./flutterwaveClient");
const { WALLET_CURRENCY } = require("./walletStore");
const money = require("./money");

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
  return asNumber(transaction?.amount);
}

function flutterwavePrincipalAmount(transaction) {
  return asNumber(transaction?.amount);
}

function flutterwaveTransactionId(transaction) {
  return asNumber(transaction?.id);
}

function canVerifyByTransactionId(transactionId) {
  const id = asNumber(transactionId);
  return id != null && id > 0;
}

function reviewRequired(reason, code) {
  return {
    ok: false,
    status: "review_required",
    reason,
    reviewCode: code,
  };
}

function validateSuccessfulFlutterwaveTransaction({
  deposit,
  transaction,
  maxDirectFundingAmount = 20_000,
}) {
  const providerTxRef = asNonEmptyString(transaction?.tx_ref);
  if (providerTxRef !== deposit.txRef) {
    return reviewRequired("Transaction reference mismatch.", "PAYMENT_REFERENCE_MISMATCH");
  }

  const providerCurrency = asNonEmptyString(transaction?.currency);
  if (providerCurrency !== WALLET_CURRENCY) {
    return reviewRequired("Currency mismatch.", "PAYMENT_CURRENCY_MISMATCH");
  }

  const isDirectFunding = asNonEmptyString(deposit.fundingIntentId) != null;
  const safeDirectFundingMaximum =
    Number.isSafeInteger(Number(maxDirectFundingAmount)) && Number(maxDirectFundingAmount) > 0 &&
      Number(maxDirectFundingAmount) <= money.MAX_WHOLE_NAIRA
      ? Number(maxDirectFundingAmount)
      : 20_000;
  let normalization;
  try {
    normalization = money.normalizeFunding(transaction?.amount,
      transaction?.app_fee == null ? [] : [{ amount: transaction.app_fee }]);
    if (money.compareDecimalToKobo(normalization.principal.reportedNgn,
      money.wholeNairaToKobo(safeDirectFundingMaximum)) > 0) {
      return reviewRequired("Verified funding principal exceeds the automatic-credit limit.", "PAYMENT_DETAILS_UNSAFE");
    }
    if (!isDirectFunding && money.compareDecimalToKobo(normalization.principal.reportedNgn,
      money.wholeNairaToKobo(deposit.requestedAmount ?? deposit.amount)) < 0) {
      return reviewRequired("Amount mismatch.", "PAYMENT_DETAILS_UNSAFE");
    }
  } catch {
    return reviewRequired("Verified funding amount or fees require review.", "PAYMENT_DETAILS_UNSAFE");
  }
  const providerTransactionId = flutterwaveTransactionId(transaction);
  if (!Number.isSafeInteger(providerTransactionId) || providerTransactionId <= 0) {
    return reviewRequired("Verified provider identity requires review.", "PAYMENT_DETAILS_UNSAFE");
  }

  return {
    ok: true,
    paidAmount: money.floorNaira(normalization.principal.amountKobo),
    normalization,
    flutterwaveTransactionId: providerTransactionId,
  };
}

async function confirmDeposit({
  wallets,
  flutterwave,
  txRef,
  transactionId,
  logger,
  maxDirectFundingAmount = Number(process.env.MAX_DEPOSIT_NGN ?? 20_000),
} = {}) {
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
    providerPrincipalNgn: typeof flutterwaveTransaction.amount === "string" ||
      typeof flutterwaveTransaction.amount === "number" ? String(flutterwaveTransaction.amount).slice(0, 128) : null,
    providerFeeNgn: typeof flutterwaveTransaction.app_fee === "string" ||
      typeof flutterwaveTransaction.app_fee === "number" ? String(flutterwaveTransaction.app_fee).slice(0, 128) : null,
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
    maxDirectFundingAmount,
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
      reviewCode: validation.reviewCode,
      flutterwaveTransactionId: providerTransactionId,
    });

    return {
      status: "review_required",
      deposit,
      flutterwaveTransaction,
      reason: validation.reason,
      reviewCode: validation.reviewCode,
    };
  }

  if (!wallets?.creditVerifiedDeposit) {
    throw new DepositConfirmationError(
      "Wallet store cannot credit deposits.",
      "wallet/credit-unavailable"
    );
  }

  let creditResult;
  try {
    const directFundingIntentId = asNonEmptyString(deposit.fundingIntentId);
    creditResult = await wallets.creditVerifiedDeposit({
      txId: deposit.txId,
      flutterwaveTransactionId: validation.flutterwaveTransactionId,
      normalization: validation.normalization,
      ...(directFundingIntentId == null
        ? {}
        : {
            creditedPrincipalAmount: validation.paidAmount,
            fundingIntentId: directFundingIntentId,
          }),
    });
  } catch (error) {
    const reviewCode =
      error?.code === "wallet/provider-transaction-conflict"
        ? "PROVIDER_TRANSACTION_CONFLICT"
        : error?.code === "wallet/account-deletion-pending"
          ? "ACCOUNT_DELETION_CONFLICT"
        : [
              "wallet/funding-intent-mismatch",
              "wallet/funding-intent-binding-invalid",
              "MONEY_AMOUNT_INVALID",
              "wallet/invalid-deposit-principal",
            ].includes(error?.code)
          ? "PAYMENT_DETAILS_UNSAFE"
          : null;
    if (reviewCode == null) throw error;
    await wallets.updateDepositConfirmationStatus?.({
      txId: deposit.txId,
      status: "review_required",
      flutterwaveTransactionId: validation.flutterwaveTransactionId,
      failureReason: error.message,
    });
    return {
      status: "review_required",
      deposit,
      flutterwaveTransaction,
      reason: error.message,
      reviewCode,
    };
  }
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
    creditedAmount: creditResult.creditedAmount ?? validation.paidAmount,
    grossAmountKobo: creditResult.grossAmountKobo ?? validation.normalization.principal.amountKobo,
    digiCampFeeKobo: creditResult.digiCampFeeKobo,
    netDepositKobo: creditResult.netDepositKobo ?? validation.normalization.principal.amountKobo,
    remainderBeforeKobo: creditResult.remainderBeforeKobo,
    remainderAfterKobo: creditResult.remainderAfterKobo ?? 0,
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
  flutterwavePrincipalAmount,
};
