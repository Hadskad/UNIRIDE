const { readFile } = require("node:fs/promises");
const { parseArgs } = require("node:util");
const { getApp } = require("firebase-admin/app");
const { commitWalletClose, generateWalletClose, recordProviderMovement, recordRoundingAdjustment, resolveDeductionCase } = require("../walletClose");
const { createWalletStore } = require("../walletStore");

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    project: { type: "string" }, date: { type: "string" }, evidence: { type: "string" },
    operator: { type: "string" }, "apply-movement": { type: "boolean" }, "resolve-case": { type: "boolean" },
    commit: { type: "boolean" }, "preview-id": { type: "string" }, "as-of": { type: "string" },
    "apply-rounding": { type: "boolean" },
  } });
  if (positionals.length || !values.project || !values.evidence) {
    throw new Error("Supply --project and --evidence, and --date for a report. Mutations require --operator with --commit, --apply-movement, --apply-rounding or --resolve-case.");
  }
  const firebase = require("../firebase");
  const firestore = firebase.firestore();
  const configuredProject = getApp().options.credential?.projectId
    ?? getApp().options.projectId ?? process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT;
  if (configuredProject !== values.project || firestore.projectId !== values.project) {
    throw new Error("Firestore target does not match --project.");
  }
  const evidence = JSON.parse(await readFile(values.evidence, "utf8"));
  if ([values["apply-movement"], values["resolve-case"], values.commit, values["apply-rounding"]].filter(Boolean).length > 1) {
    throw new Error("Choose one operation.");
  }
  let result;
  if (values["apply-movement"] || values["resolve-case"] || values["apply-rounding"]) {
    const apply = values["apply-rounding"] ? recordRoundingAdjustment :
      values["apply-movement"] ? recordProviderMovement : resolveDeductionCase;
    result = await apply({ firestore, wallets: createWalletStore({ firestore }),
      input: evidence, operator: values.operator });
  } else if (values.commit) {
    result = await commitWalletClose({ firestore, day: values.date, evidence, operator: values.operator,
      asOf: JSON.parse(values["as-of"] ?? "null"), previewId: values["preview-id"] });
  } else {
    result = await generateWalletClose({ firestore, day: values.date, evidence });
  }
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (result.balancedAgainstEvidence === false) process.exitCode = 2;
}

main().catch((error) => {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
});

