process.env.SEAT_COUNTS =
  process.env.SEAT_COUNTS ||
  Array.from({ length: 20 }, () => "1").join(",");
process.env.REQUEST_STAGGER_MS = process.env.REQUEST_STAGGER_MS || "0";

require("./create-shared-pool-mixed-seats-api");
