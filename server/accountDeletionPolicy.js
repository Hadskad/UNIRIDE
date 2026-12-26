const ACTIVE_ACCOUNT_DELETION_STATUSES = new Set([
  "processing",
  "retry_scheduled",
]);

const ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED =
  "ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED";
const ACCOUNT_DELETION_CANCELLED_FUNDS_MESSAGE =
  "A deposit was received while your account was being closed. Account deletion was cancelled so your funds remain available.";

class AccountDeletionCancelledFundsReceivedError extends Error {
  constructor() {
    super(ACCOUNT_DELETION_CANCELLED_FUNDS_MESSAGE);
    this.name = "AccountDeletionCancelledFundsReceivedError";
    this.code = ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED;
    this.statusCode = 409;
  }
}

function isActiveAccountDeletionStatus(value) {
  return ACTIVE_ACCOUNT_DELETION_STATUSES.has(value);
}

function isAccountDeletionCancelledFundsReceivedError(error) {
  return error?.code === ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED;
}

module.exports = {
  ACCOUNT_DELETION_CANCELLED_FUNDS_MESSAGE,
  ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED,
  AccountDeletionCancelledFundsReceivedError,
  isAccountDeletionCancelledFundsReceivedError,
  isActiveAccountDeletionStatus,
};
