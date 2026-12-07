const { createPayoutGatewayClient } = require("./payoutGatewayClient");

const TRANSFER_METHODS = new Set([
  "getTransferAccessToken",
  "createDirectBankTransfer",
  "recoverDirectBankTransfer",
  "replayDirectBankTransfer",
  "retrieveTransfer",
]);

function withoutDirectTransferMethods(client) {
  if (client == null || typeof client !== "object") return {};
  return Object.fromEntries(Object.entries(client).filter(([key]) => !TRANSFER_METHODS.has(key)));
}

function configureWithdrawalProvider({ flutterwave, env = process.env, logger } = {}) {
  const transport = (env.WITHDRAWAL_PROVIDER_TRANSPORT ?? "direct").toString().trim();
  if (transport !== "fly_gateway_v1") return flutterwave;

  const paymentMethods = withoutDirectTransferMethods(flutterwave);
  try {
    const gateway = createPayoutGatewayClient({
      baseUrl: env.PAYOUT_GATEWAY_BASE_URL,
      keyId: env.PAYOUT_GATEWAY_HMAC_KEY_ID,
      hmacSecret: env.PAYOUT_GATEWAY_HMAC_SECRET,
      logger,
      ambiguousRecoveryEnabled:
        env.PAYOUT_AMBIGUOUS_RECOVERY_ENABLED?.toString().trim().toLowerCase() ===
        "true",
    });
    return { ...paymentMethods, ...gateway };
  } catch (error) {
    logger?.error?.({
      event: "payout_gateway_configuration_invalid",
      transport,
      err: String(error),
    });
    return paymentMethods;
  }
}

module.exports = {
  configureWithdrawalProvider,
  withoutDirectTransferMethods,
};
