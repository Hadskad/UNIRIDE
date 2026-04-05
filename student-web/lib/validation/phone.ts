const E164_PHONE = /^\+[1-9]\d{7,14}$/;

export function normalizePhone(value: string) {
  return value.trim().replaceAll(/[\s\-().]/g, "");
}

export function validateE164Phone(value: string) {
  return E164_PHONE.test(value);
}
