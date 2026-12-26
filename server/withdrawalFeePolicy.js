const money = require("./money");
const WALLET_CURRENCY = "NGN";
const LAGOS_TIME_ZONE = "Africa/Lagos";
const DEFAULT_WITHDRAWAL_SERVICE_FEE_NGN = 0;
const DEFAULT_WITHDRAWAL_FREE_WINDOWS = "13:00-13:30,19:00-19:30";
const WITHDRAWAL_FEE_POLICY_VERSION = "withdrawal_fee_v1";
const FREE_WITHDRAWAL_FEE_POLICY_VERSION = "withdrawal_fee_free_window_v1";

const lagosClockFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: LAGOS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function configError(message) {
  const error = new Error(message);
  error.code = "withdrawal/policy-config-invalid";
  return error;
}

function readPositiveIntegerEnv(key, fallback, env = process.env) {
  const raw = env?.[key];
  if (raw == null || raw === "") return fallback;

  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed > money.MAX_WHOLE_NAIRA || parsed <= 0) {
    throw configError(`${key} must be a positive integer.`);
  }
  return parsed;
}

function readNonNegativeIntegerEnv(key, fallback, env = process.env) {
  const raw = env?.[key];
  if (raw == null || raw === "") return fallback;

  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed > money.MAX_WHOLE_NAIRA || parsed < 0) {
    throw configError(`${key} must be a non-negative integer.`);
  }
  return parsed;
}

function parseTimeMinute(raw, fieldName) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(raw ?? "");
  if (!match) {
    throw configError(`${fieldName} must use 24-hour HH:MM format.`);
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour * 60 + minute;
}

function formatTimeLabel(minuteOfDay) {
  const hour = Math.floor(minuteOfDay / 60);
  const minute = minuteOfDay % 60;
  const displayHour = hour % 12 === 0 ? 12 : hour % 12;
  const suffix = hour >= 12 ? "PM" : "AM";
  return `${displayHour}:${String(minute).padStart(2, "0")} ${suffix}`;
}

function parseFreeWithdrawalWindows(env = process.env) {
  const rawConfig =
    env?.WITHDRAWAL_FREE_WINDOWS_LAGOS?.toString().trim() ||
    DEFAULT_WITHDRAWAL_FREE_WINDOWS;
  const segments = rawConfig
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (segments.length === 0) {
    throw configError(
      "WITHDRAWAL_FREE_WINDOWS_LAGOS must contain at least one time window."
    );
  }

  return segments.map((segment, index) => {
    const parts = segment.split("-").map((entry) => entry.trim());
    if (parts.length !== 2) {
      throw configError(
        `WITHDRAWAL_FREE_WINDOWS_LAGOS window ${index + 1} must use HH:MM-HH:MM format.`
      );
    }

    const startMinute = parseTimeMinute(
      parts[0],
      `WITHDRAWAL_FREE_WINDOWS_LAGOS window ${index + 1} start`
    );
    const endMinute = parseTimeMinute(
      parts[1],
      `WITHDRAWAL_FREE_WINDOWS_LAGOS window ${index + 1} end`
    );
    if (endMinute <= startMinute) {
      throw configError(
        `WITHDRAWAL_FREE_WINDOWS_LAGOS window ${index + 1} must end after it starts.`
      );
    }

    return {
      startTime: parts[0],
      endTime: parts[1],
      startMinute,
      endMinute,
      label: `${formatTimeLabel(startMinute)} - ${formatTimeLabel(endMinute)} WAT`,
    };
  });
}

function getLagosClock(nowMs = Date.now()) {
  const timestamp = new Date(nowMs);
  if (Number.isNaN(timestamp.getTime())) {
    throw new Error("nowMs must be a valid timestamp.");
  }

  const mapped = Object.create(null);
  for (const part of lagosClockFormatter.formatToParts(timestamp)) {
    mapped[part.type] = part.value;
  }

  const year = mapped.year;
  const month = mapped.month;
  const day = mapped.day;
  const hour = mapped.hour;
  const minute = mapped.minute;
  const second = mapped.second;
  return {
    dayKey: `${year}-${month}-${day}`,
    localTime: `${hour}:${minute}`,
    localDate: `${year}-${month}-${day}`,
    minuteOfDay: Number(hour) * 60 + Number(minute),
    secondOfMinute: Number(second),
  };
}

function resolveWithdrawalFeePolicy({ nowMs = Date.now(), env = process.env } = {}) {
  const serviceFeeNgn = readNonNegativeIntegerEnv(
    "WITHDRAWAL_SERVICE_FEE_NGN",
    DEFAULT_WITHDRAWAL_SERVICE_FEE_NGN,
    env
  );
  const freeWithdrawalWindows = parseFreeWithdrawalWindows(env);
  const clock = getLagosClock(nowMs);
  const activeWindow =
    freeWithdrawalWindows.find(
      (window) =>
        clock.minuteOfDay >= window.startMinute &&
        clock.minuteOfDay < window.endMinute
    ) ?? null;

  return {
    timeZone: LAGOS_TIME_ZONE,
    dayKey: clock.dayKey,
    localDate: clock.localDate,
    localTime: clock.localTime,
    serviceFeeNgn,
    isFreeWithdrawalWindow: activeWindow != null,
    activeWindow:
      activeWindow == null
        ? null
        : {
            startTime: activeWindow.startTime,
            endTime: activeWindow.endTime,
            label: activeWindow.label,
          },
    freeWithdrawalWindows: freeWithdrawalWindows.map((window) => ({
      startTime: window.startTime,
      endTime: window.endTime,
      label: window.label,
    })),
    feePolicyVersion:
      activeWindow == null
        ? WITHDRAWAL_FEE_POLICY_VERSION
        : FREE_WITHDRAWAL_FEE_POLICY_VERSION,
  };
}

function quoteWithdrawal({
  amount,
  nowMs = Date.now(),
  env = process.env,
} = {}) {
  const normalizedAmount = Number(amount);
  if (!Number.isSafeInteger(normalizedAmount) || normalizedAmount > money.MAX_WHOLE_NAIRA || normalizedAmount <= 0) {
    throw new Error("amount must be a positive integer.");
  }

  const policy = resolveWithdrawalFeePolicy({ nowMs, env });
  const feeAmount = policy.isFreeWithdrawalWindow ? 0 : policy.serviceFeeNgn;

  return {
    amount: normalizedAmount,
    currency: WALLET_CURRENCY,
    feeAmount,
    netAmount: money.subtract(normalizedAmount, feeAmount),
    feePolicyVersion: policy.feePolicyVersion,
    timeZone: policy.timeZone,
    dayKey: policy.dayKey,
    localDate: policy.localDate,
    localTime: policy.localTime,
    isFreeWithdrawalWindow: policy.isFreeWithdrawalWindow,
    activeWindow: policy.activeWindow,
    freeWithdrawalWindows: policy.freeWithdrawalWindows,
  };
}

module.exports = {
  DEFAULT_WITHDRAWAL_FREE_WINDOWS,
  DEFAULT_WITHDRAWAL_SERVICE_FEE_NGN,
  FREE_WITHDRAWAL_FEE_POLICY_VERSION,
  LAGOS_TIME_ZONE,
  WITHDRAWAL_FEE_POLICY_VERSION,
  getLagosClock,
  parseFreeWithdrawalWindows,
  quoteWithdrawal,
  resolveWithdrawalFeePolicy,
};
