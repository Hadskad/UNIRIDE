const { readFileSync } = require("node:fs");
const files = process.argv.slice(2);
const profiles = new Map([
  ["distributed", { rate: 10, seconds: 1800 }],
  ["concentrated", { rate: 10, seconds: 1800 }],
  ["headroom", { rate: 20, seconds: 1800 }],
  ["spike", { rate: 50, seconds: 180 }],
  ["mixed", { rate: 10, seconds: 1800, topUps: 300, payouts: 151 }],
]);

function read(path) {
  return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
}

function percentile(values, fraction) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * fraction) - 1];
}

function latency(run) {
  const workload = profiles.get(run.profile);
  const metrics = run.metrics ?? {};
  const api = metrics.wallet_qr_receipt_ms?.values;
  const success = metrics.wallet_e2e_success?.values?.rate;
  const drops = metrics.dropped_iterations?.values?.count ?? 0;
  const expectedQr = workload == null ? null : workload.rate * workload.seconds;
  if (run.project !== "uniride-staging" || !/^[a-f0-9]{7,40}$/.test(run.sha ?? "") ||
      !workload || run.qrRate !== workload.rate || !api ||
      api.count !== expectedQr || metrics.wallet_qr_success_count?.values?.count !== expectedQr ||
      (run.profile === "mixed" &&
        (metrics.wallet_topup_success_count?.values?.count !== workload.topUps ||
        metrics.wallet_payout_success_count?.values?.count !== workload.payouts)) ||
      ![api["p(95)"], api["p(99)"]].every((value) => Number.isFinite(value) && value > 0) ||
      success !== 1 || drops !== 0 ||
      !Array.isArray(run.appSamplesMs) || run.appSamplesMs.length < 100 ||
      !run.appSamplesMs.every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error("Incomplete or failing staging evidence for " + run.runId + ".");
  }
  return {
    apiP95: api["p(95)"], apiP99: api["p(99)"],
    appP95: percentile(run.appSamplesMs, 0.95), appP99: percentile(run.appSamplesMs, 0.99),
  };
}

try {
  if (files.length !== 6) throw new Error("Pass three baseline/candidate pairs in run order.");
  const runs = files.map(read);
  const distinct = new Set(runs.map((run) => run.runId));
  if (distinct.size !== 6 || runs.every((run) => run.sha === runs[0].sha) ||
      runs.some((run, index) => run.sha !== runs[index % 2].sha ||
        run.profile !== runs[0].profile || run.qrRate !== runs[0].qrRate || !run.runId)) {
    throw new Error("Supply unique runs for two builds using the same staging workload.");
  }
  const differences = [];
  for (let i = 0; i < runs.length; i += 2) {
    const baseline = latency(runs[i]);
    const candidate = latency(runs[i + 1]);
    differences.push(Object.fromEntries(Object.keys(baseline).map((key) =>
      [key, candidate[key] - baseline[key]])));
  }
  const passed = differences.every((pair) => Object.values(pair).every((difference) => difference <= 0));
  process.stdout.write(JSON.stringify({ profile: runs[0].profile, passed, differencesMs: differences }, null, 2) + "\n");
  if (!passed) process.exitCode = 1;
} catch (error) {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
}

