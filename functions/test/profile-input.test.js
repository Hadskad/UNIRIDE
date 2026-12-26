const test = require("node:test");
const assert = require("node:assert/strict");

const { normalizeCompleteUserProfileInput } = require("../src/profileInput");

test("normalizeCompleteUserProfileInput prefers verified auth phone when available", () => {
  const result = normalizeCompleteUserProfileInput(
    {
      appRole: "student",
      name: "Ada",
      phone: "+2348000000001",
    },
    {
      phone_number: "+2348000000000",
    }
  );

  assert.deepEqual(result, {
    appRole: "student",
    name: "Ada",
    phone: "+2348000000000",
    plateNumber: null,
  });
});

test("normalizeCompleteUserProfileInput requires a plate number for riders", () => {
  assert.throws(() => {
    normalizeCompleteUserProfileInput(
      {
        appRole: "rider",
        name: "Driver Dan",
        phone: "+2348000000000",
      },
      {}
    );
  }, /plate number/i);
});
