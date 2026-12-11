const { lstat, mkdir, readFile, readdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { buildCells, readProfile } = require('../server/loadTest/paymentAdmissionAb');

function keyOf(cell, fields) {
  return fields.map((field) => `${field}=${cell[field]}`).join('|');
}

function groupResults(results, fields) {
  const grouped = new Map();
  for (const result of results) {
    const key = keyOf(result.cell, fields);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(result);
  }
  return grouped;
}

function groupState(rows, repetitions) {
  const repetitionValues = new Set((rows ?? []).map((row) => row.cell?.repetition));
  const valid = Array.isArray(rows) && rows.length === repetitions &&
    repetitionValues.size === repetitions &&
    rows.every((row) => row.complete === true && row.harnessValid === true &&
      row.audit?.financialSafetyPassed === true);
  return {
    valid,
    passed: valid && rows.every((row) => row.passed === true),
    failed: valid && rows.some((row) => row.passed !== true),
  };
}

function allPassed(rows, repetitions) {
  return groupState(rows, repetitions).passed;
}

function classify(results, repetitions) {
  const classifications = [];
  const evidence = [];
  const dimensions = ['apiInstances', 'topology', 'mode', 'totalUsers'];
  const groups = groupResults(results, dimensions);
  const state = (cell) => groupState(groups.get(keyOf(cell, dimensions)), repetitions);
  const representatives = [...groups.values()].map((rows) => rows[0].cell);
  for (const cell of representatives) {
    if (cell.mode !== 'cold') continue;
    const warm = { ...cell, mode: 'warm' };
    if (state(cell).failed && state(warm).passed) {
      evidence.push({ type: 'warm_passes_cold_fails', cold: keyOf(cell, dimensions), warm: keyOf(warm, dimensions) });
    }
  }
  if (evidence.some((item) => item.type === 'warm_passes_cold_fails')) {
    classifications.push('Connection preparation/reuse is a supported client-side mitigation.');
  }
  for (const cell of representatives) {
    if (cell.topology !== 'laptop-single') continue;
    const split = { ...cell, topology: 'laptop-cloud-split' };
    if (state(cell).failed && state(split).passed) {
      evidence.push({ type: 'split_passes_single_fails', single: keyOf(cell, dimensions), split: keyOf(split, dimensions) });
    }
  }
  if (evidence.some((item) => item.type === 'split_passes_single_fails')) {
    classifications.push('Shared-source network/NAT concentration is implicated.');
  }
  for (const cell of representatives) {
    if (cell.apiInstances !== 1) continue;
    const two = { ...cell, apiInstances: 2 };
    if (state(cell).failed && state(two).passed) {
      evidence.push({ type: 'two_instances_pass_one_fails', one: keyOf(cell, dimensions), two: keyOf(two, dimensions) });
    }
  }
  if (evidence.some((item) => item.type === 'two_instances_pass_one_fails')) {
    classifications.push('Two staging API instances are a verified capacity improvement.');
  }
  const admittedButSlow = results.filter((result) =>
    result.complete && result.harnessValid === true &&
    result.audit?.financialSafetyPassed === true &&
    result.counts?.admitted === result.counts?.expected &&
    result.latencyMs?.max > 20000);
  if (admittedButSlow.length > 0) {
    classifications.push('Admission succeeds but API/Firestore processing exceeds the client deadline.');
    evidence.push({ type: 'admitted_but_slow', cellIds: admittedButSlow.map((row) => row.cell.cellId) });
  }
  const preHttpAcrossScaledSources = representatives.some((cell) => {
    if (cell.apiInstances !== 2) return false;
    const single = { ...cell, topology: 'laptop-single' };
    const split = { ...cell, topology: 'laptop-cloud-split' };
    return state(single).failed && state(split).failed;
  });
  if (preHttpAcrossScaledSources) {
    classifications.push('Failures persist across source topology at two instances; inspect Render edge/ingress evidence.');
  }
  if (classifications.length === 0) {
    classifications.push(results.every((result) => result.passed)
      ? 'No payment admission failure was observed in the supplied complete matrix.'
      : 'The supplied evidence does not isolate one supported bottleneck.');
  }
  return { classifications, evidence };
}

async function readJson(filePath) {
  return JSON.parse((await readFile(filePath, 'utf8')).replace(/^\uFEFF/, ''));
}

async function discoverEvidencePaths(rootPath) {
  const root = path.resolve(rootPath);
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error('--evidence-root must be a real directory, not a symlink.');
  }
  const found = { cells: [], render: [] };
  let visited = 0;
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      visited += 1;
      if (visited > 10000) throw new Error('Evidence root contains too many entries.');
      const entryPath = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await walk(entryPath);
        continue;
      }
      if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== '.json') continue;
      let value;
      try {
        value = await readJson(entryPath);
      } catch {
        continue;
      }
      if (value?.manifestType === 'payment-admission-ab-cell-analysis') found.cells.push(entryPath);
      if (value?.manifestType === 'payment-admission-ab-render-evidence') found.render.push(entryPath);
    }
  }
  await walk(root);
  found.cells.sort();
  found.render.sort();
  return found;
}

async function main() {
  const { values } = parseArgs({ options: {
    profile: {
      type: 'string',
      default: path.resolve(__dirname, 'payment-admission-ab-profile.json'),
    },
    'evidence-root': { type: 'string' },
    cell: { type: 'string', multiple: true },
    render: { type: 'string', multiple: true },
    output: { type: 'string' },
    csv: { type: 'string' },
    markdown: { type: 'string' },
  } });
  if ((!values.cell?.length && !values['evidence-root']) || !values.output) {
    throw new Error('Use --evidence-root or at least one --cell, plus --output.');
  }
  const profileResult = await readProfile(path.resolve(values.profile));
  const repetitions = profileResult.profile.repetitions;
  const discovered = values['evidence-root']
    ? await discoverEvidencePaths(values['evidence-root'])
    : { cells: [], render: [] };
  const cellPaths = [...new Set([...(values.cell ?? []).map(path.resolve), ...discovered.cells])];
  const renderPaths = [...new Set([...(values.render ?? []).map(path.resolve), ...discovered.render])];
  if (cellPaths.length === 0) throw new Error('No cell analyses were found.');
  const allResults = await Promise.all(cellPaths.map((file) => readJson(file)));
  const first = allResults[0];
  if (first?.manifestType !== 'payment-admission-ab-cell-analysis') {
    throw new Error('Cell analysis identity is invalid.');
  }
  if (first.profileSha256 !== profileResult.sha256) {
    throw new Error('Cell analyses do not match the selected A/B profile.');
  }
  const canonicalCells = new Map(buildCells(profileResult.profile)
    .map((cell) => [cell.cellId, cell]));
  const byCellId = new Map();
  for (const result of allResults) {
    if (result?.manifestType !== first.manifestType || result.campaignId !== first.campaignId ||
        result.releaseSha !== first.releaseSha || result.profileSha256 !== first.profileSha256 ||
        !result.cell?.cellId ||
        !canonicalCells.has(result.cell.cellId) ||
        JSON.stringify(result.cell) !== JSON.stringify(canonicalCells.get(result.cell.cellId))) {
      throw new Error('Cell analyses are mismatched or invalid.');
    }
    if (!byCellId.has(result.cell.cellId)) byCellId.set(result.cell.cellId, []);
    byCellId.get(result.cell.cellId).push(result);
  }
  const supersededExecutions = [];
  const results = [];
  for (const [cellId, rows] of byCellId) {
    rows.sort((left, right) => (left.execution ?? 1) - (right.execution ?? 1));
    if (rows.length === 1) {
      results.push(rows[0]);
      continue;
    }
    const [prior, replacement, ...extra] = rows;
    if (extra.length > 0 || (prior.execution ?? 1) !== 1 || replacement.execution !== 2 ||
        prior.audit?.financialSafetyPassed !== true ||
        prior.harnessValid !== false || prior.passed !== false) {
      throw new Error(`Cell ${cellId} has an unauthorized duplicate/replacement analysis.`);
    }
    supersededExecutions.push({ cellId, execution: 1 });
    results.push(replacement);
  }
  const seen = new Set(results.map((result) => result.cell.cellId));
  const render = await Promise.all(renderPaths.map((file) => readJson(file)));
  const analysisExecutionKeys = new Set(allResults.map((result) =>
    `${result.cell.cellId}:x${result.execution ?? 1}`));
  const renderByExecution = new Map();
  for (const evidence of render) {
    const evidenceKey = `${evidence?.cellId}:x${evidence?.execution ?? 1}`;
    if (evidence?.manifestType !== 'payment-admission-ab-render-evidence' ||
        evidence.campaignId !== first.campaignId || evidence.releaseSha !== first.releaseSha ||
        evidence.profileSha256 !== first.profileSha256 || evidence.passed !== true ||
        ![1, 2, 3].includes(evidence.expectedInstances) || !evidence.cellId ||
        !analysisExecutionKeys.has(evidenceKey) || renderByExecution.has(evidenceKey)) {
      throw new Error('Render evidence is invalid, mismatched, or failed.');
    }
    renderByExecution.set(evidenceKey, evidence);
  }
  for (const result of allResults) {
    const evidence = renderByExecution.get(
      `${result.cell.cellId}:x${result.execution ?? 1}`
    );
    if (!evidence || evidence.expectedInstances !== result.cell.apiInstances ||
        evidence.execution !== (result.execution ?? 1) ||
        evidence.expectedManifestSha256 !== result.expectedManifestSha256) {
      throw new Error(`Exact-window Render evidence is missing for ${result.cell.cellId}.`);
    }
  }
  const requiredBase = [...canonicalCells.values()].filter((cell) => cell.apiInstances <= 2);
  const missingBase = requiredBase.filter((cell) => !seen.has(cell.cellId));
  const stageTwoResults = results.filter((result) => result.cell.apiInstances === 2);
  const stageTwoEligibleFailure = stageTwoResults.some((result) =>
    result.complete === true && result.harnessValid === true &&
    result.audit?.financialSafetyPassed === true && result.passed !== true &&
    (result.counts?.admitted < result.counts?.expected ||
      result.counts?.succeeded < result.counts?.expected ||
      result.latencyMs?.max > profileResult.profile.requestTimeoutSeconds * 1000));
  const stageThreeResults = results.filter((result) => result.cell.apiInstances === 3);
  const findings = [];
  if (missingBase.length > 0) {
    findings.push(`The required stage-1/stage-2 matrix is missing ${missingBase.length} cell(s).`);
  }
  if (stageThreeResults.length > 0 && !stageTwoEligibleFailure) {
    findings.push('Stage 3 was exercised without a complete, harness-valid, financially safe stage-2 failure.');
  }
  if (stageThreeResults.length > 0) {
    const requiredStageThree = [...canonicalCells.values()].filter((cell) => cell.apiInstances === 3);
    const missingStageThree = requiredStageThree.filter((cell) => !seen.has(cell.cellId));
    if (missingStageThree.length > 0) {
      findings.push(`The conditional stage-3 matrix is missing ${missingStageThree.length} cell(s).`);
    }
  }
  const auditFailures = results.filter((result) =>
    result.audit?.financialSafetyPassed !== true);
  if (auditFailures.length > 0) {
    findings.push('One or more authoritative financial-safety audits are missing or failed.');
  }
  const incomplete = results.filter((result) => !result.complete);
  if (incomplete.length > 0) findings.push('One or more cell analyses are incomplete.');
  const invalidHarness = results.filter((result) => result.harnessValid !== true);
  if (invalidHarness.length > 0) findings.push('One or more supplied cells are harness-invalid.');
  const stageTwoExpectedCount = [...canonicalCells.values()]
    .filter((cell) => cell.apiInstances === 2).length;
  const stageThreeExpectedCount = [...canonicalCells.values()]
    .filter((cell) => cell.apiInstances === 3).length;
  const stageTwoPassed = stageTwoResults.length === stageTwoExpectedCount &&
    stageTwoResults.every((result) => result.passed === true);
  const stageThreePassed = stageThreeResults.length === stageThreeExpectedCount &&
    stageThreeResults.every((result) => result.passed === true);
  const certifiedStage = stageTwoPassed ? 2 : stageThreePassed ? 3 : null;
  if (certifiedStage == null) findings.push('Neither the complete stage-2 nor stage-3 matrix passed.');
  const classification = classify(results, repetitions);
  const rows = results.map((result) => ({
    cellId: result.cell.cellId,
    instances: result.cell.apiInstances,
    topology: result.cell.topology,
    mode: result.cell.mode,
    users: result.cell.totalUsers,
    repetition: result.cell.repetition,
    passed: result.passed,
    admitted: result.counts?.admitted,
    succeeded: result.counts?.succeeded,
    p95Ms: result.latencyMs?.p95,
    p99Ms: result.latencyMs?.p99,
    maxMs: result.latencyMs?.max,
  })).sort((a, b) => a.cellId.localeCompare(b.cellId));
  const report = {
    schemaVersion: 1,
    manifestType: 'payment-admission-ab-campaign-analysis',
    campaignId: first.campaignId,
    releaseSha: first.releaseSha,
    profileSha256: first.profileSha256,
    generatedAt: new Date().toISOString(),
    cellCount: results.length,
    renderEvidenceCount: render.length,
    supersededExecutions,
    stageThreePermitted: stageTwoEligibleFailure,
    certifiedApiInstances: certifiedStage,
    financialSafetyPassed: auditFailures.length === 0,
    passed: findings.length === 0 && certifiedStage != null,
    classifications: classification.classifications,
    classificationEvidence: classification.evidence,
    findings,
    cells: rows,
  };
  for (const file of [values.output, values.csv, values.markdown].filter(Boolean)) {
    await mkdir(path.dirname(path.resolve(file)), { recursive: true });
  }
  await writeFile(values.output, `${JSON.stringify(report, null, 2)}\n`, {
    encoding: 'utf8', flag: 'wx',
  });
  if (values.csv) {
    const headers = Object.keys(rows[0] ?? {});
    const csv = [headers.join(','), ...rows.map((row) =>
      headers.map((header) => row[header] ?? '').join(','))].join('\n') + '\n';
    await writeFile(values.csv, csv, { encoding: 'utf8', flag: 'wx' });
  }
  if (values.markdown) {
    const markdown = [
      `# Payment admission A/B campaign: ${first.campaignId}`,
      '',
      `Result: **${report.passed ? 'PASS' : 'FAIL'}**`,
      '',
      '## Evidence-driven classification',
      '',
      ...report.classifications.map((item) => `- ${item}`),
      '',
      '## Findings',
      '',
      ...(report.findings.length ? report.findings : ['None.']).map((item) => `- ${item}`),
      '',
    ].join('\n');
    await writeFile(values.markdown, markdown, { encoding: 'utf8', flag: 'wx' });
  }
  process.stdout.write(`Campaign ${first.campaignId}: ${report.passed ? 'PASS' : 'FAIL'}; ` +
    `${results.length} analyzed cells.\n`);
  if (!report.passed) process.exitCode = 2;
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  allPassed,
  classify,
  discoverEvidencePaths,
  groupResults,
  groupState,
};
