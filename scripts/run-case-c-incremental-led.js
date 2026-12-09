'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!key.startsWith('--')) throw new Error('Unexpected argument: ' + key);
    const name = key.slice(2), value = argv[++i];
    if (!value || value.startsWith('--')) throw new Error(key + ' requires a value');
    out[name] = value;
  }
  for (const key of ['session', 'project', 'schematic', 'pcb', 'board']) if (!out[key]) throw new Error('Missing required option --' + key);
  return out;
}
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
}
function runCli(cli, args, action) {
  const result = spawnSync(cli, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (result.error) throw new Error(action + ': ' + result.error.message);
  const text = (result.stdout || '').trim() || (result.stderr || '').trim();
  if (result.status !== 0) throw new Error(action + ' CLI failed (' + result.status + '): ' + text.slice(-4000));
  try { return JSON.parse(text.trim()); }
  catch { throw new Error(action + ' returned non-JSON output: ' + text.slice(-4000)); }
}
function main() {
  const options = parseArgs(process.argv.slice(2));
  const cli = options.cli || process.env.LCEDA_PRO_CLI || 'lceda-pro.exe';
  const runId = new Date().toISOString().replace(/[:.]/g, '-') + '-case-c';
  const outDir = path.resolve('out', 'case-c-runs', runId);
  fs.mkdirSync(path.join(outDir, 'actions'), { recursive: true });
  const log = { schemaVersion: 1, runId, startedAt: new Date().toISOString(), cli, options: { session: options.session, project: options.project, schematic: options.schematic, pcb: options.pcb, board: options.board }, stages: [], status: 'running' };
  const save = () => fs.writeFileSync(path.join(outDir, 'run.json'), JSON.stringify(log, null, 2) + '\n');
  const invoke = (name, args, success) => {
    const envelope = runCli(cli, ['invoke', '--session', options.session, '--code-file', path.resolve('scripts', name + '.js'), '--args', JSON.stringify(args), '--timeout', '240000'], name);
    const savedEnvelope = structuredClone(envelope);
    if (name === 'export-agent-case-a-manufacturing' && savedEnvelope.value && savedEnvelope.value.files) for (const file of Object.values(savedEnvelope.value.files)) delete file.base64;
    const actionFile = String(log.stages.length + 1).padStart(2, '0') + '-' + name + '.json';
    fs.writeFileSync(path.join(outDir, 'actions', actionFile), JSON.stringify(savedEnvelope, null, 2) + '\n');
    if (!envelope.ok) throw new Error(name + ' invocation failed: ' + JSON.stringify(envelope.error));
    if (!success(envelope.value)) {
      const value = envelope.value || {};
      const diagnostics = Object.fromEntries(['drc', 'placementRepair', 'beforeDrc', 'afterDrc', 'routingCompleted', 'pcbVerified'].filter(key => value[key] !== undefined).map(key => [key, value[key]]));
      throw new Error(name + ' returned an unsuccessful business result' + (Object.keys(diagnostics).length ? ': ' + JSON.stringify(diagnostics) : ''));
    }
    log.stages.push({ name, status: 'passed' }); save();
    return envelope.value;
  };
  try {
    const doctor = runCli(cli, ['doctor'], 'doctor');
    if (!doctor.ok || !doctor.value.connected || !doctor.value.versionMatch) throw new Error('EDA CLI doctor preflight failed');
    const mode = runCli(cli, ['mode', 'query'], 'mode query');
    if (!mode.ok || !mode.value || !mode.value.mode) throw new Error('EDA mode query failed');
    const sessions = runCli(cli, ['session', 'list'], 'session list');
    const session = (sessions.value || []).find(item => item.sessionId === options.session && item.status === 'alive');
    if (!session) throw new Error('Requested EDA session is not alive');
    log.eda = { version: doctor.value.bridgeVersion, endpoint: doctor.value.endpoint, mode: mode.value.mode };
    save();
    const baseline = JSON.parse(fs.readFileSync(path.resolve('docs/evidence/case-a-baseline-netlist-2026-12-09.json'), 'utf8'));
    
    const identityArgs = { projectId: options.project, schematicUuid: options.schematic, pcbUuid: options.pcb, boardName: options.board };
    const initial = invoke('readback-case-c-incremental-led', identityArgs, value => value.project.uuid === options.project && value.schematic.uuid === options.schematic && value.pcb.uuid === options.pcb && value.schematic.drcCount === 0 && value.pcb.drc.state === 'passed' && value.pcb.drc.totalCount === 0);
    const initialNetlist = { components: initial.schematic.components, nets: initial.schematic.nets };
    if (JSON.stringify(stable(initialNetlist)) !== JSON.stringify(stable({ components: baseline.components, nets: baseline.nets }))) throw new Error('Target project netlist differs from the checked-in Case A baseline; no EDA write was attempted');
    const runtimeBaselinePath = path.join(outDir, 'baseline-netlist.json');
    fs.writeFileSync(runtimeBaselinePath, JSON.stringify({ schemaVersion: 1, projectId: options.project, components: initialNetlist.components, nets: initialNetlist.nets }, null, 2) + '\n');
    const added = invoke('add-case-a-second-led', { projectId: options.project, schematicUuid: options.schematic, expectedRefs: Object.keys(baseline.components) }, value => value.diff.status === 'within_scope' && value.drc.count === 0 && value.saved && value.persisted.ok);
    const pcb = invoke('apply-case-a-second-led-to-pcb', identityArgs, value => {
      const groups = value.drc?.groups;
      return value.saved && value.scope.secondLedImported && value.scope.newPadsMatchedSchematic
        && Array.isArray(groups) && groups.every(group => ['Connection Error', 'Clearance Error'].includes(group.name) || group.count === 0)
        && Number.isInteger(groups.find(group => group.name === 'Connection Error')?.count)
        && groups.find(group => group.name === 'Connection Error').count <= 3;
    });
    const clearanceCount = pcb.drc.groups.find(group => group.name === 'Clearance Error')?.count || 0;
    const placementRepair = clearanceCount > 0
      ? invoke('repair-case-c-pre-route-placement', identityArgs, value => value.saved && value.freshDrcRequired && value.positions?.R4?.x === 810 && value.positions?.R4?.y === -730 && value.positions?.D2?.x === 920 && value.positions?.D2?.y === -730)
      : { attempted: false, reason: null };
    const preRoute = invoke('verify-case-c-pre-route-drc', identityArgs, value => {
      const groups = value.drc?.groups;
      return value.positions?.R4?.x === 810 && value.positions?.R4?.y === -730 && value.positions?.D2?.x === 920 && value.positions?.D2?.y === -730
        && Array.isArray(groups) && groups.every(group => group.name === 'Connection Error' || group.count === 0)
        && groups.find(group => group.name === 'Connection Error')?.count === 3;
    });
    const routing = invoke('route-case-a-second-led-update', { projectId: options.project, pcbUuid: options.pcb, boardName: options.board }, value => value.routingCompleted && value.pcbVerified);
    const current = invoke('readback-case-c-incremental-led', identityArgs, value => value.project.uuid === options.project && value.schematic.drcCount === 0 && value.pcb.drc.state === 'passed' && value.pcb.drc.totalCount === 0);
    const exportResult = invoke('export-agent-case-a-manufacturing', { projectId: options.project, pcbUuid: options.pcb, boardName: options.board }, value => value.drc.state === 'passed' && value.drc.totalCount === 0 && value.scope.exportsGenerated);
    const artifactsDir = path.join(outDir, 'exports'); fs.mkdirSync(artifactsDir, { recursive: true });
    const artifactRecords = [];
    for (const [key, filename] of [['gerber', 'case-c-provisional-gerber.zip'], ['bom', 'case-c-provisional-bom.csv'], ['pickAndPlace', 'case-c-provisional-pick-and-place.csv']]) {
      const file = exportResult.files[key], bytes = Buffer.from(file.base64, 'base64'); fs.writeFileSync(path.join(artifactsDir, filename), bytes);
      artifactRecords.push({ type: key, path: path.join(artifactsDir, filename), size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
    }
    const evidence = { schemaVersion: 1, date: new Date().toISOString().slice(0, 10), case: 'C', project: { uuid: options.project }, baseline: { components: baseline.components, nets: baseline.nets }, current: { components: current.schematic.components, nets: current.schematic.nets }, schematicDrc: current.schematic.drcCount, pcb: current.pcb, addResult: added.diff, preRouteDrc: preRoute.drc, placementRepair: { attempted: clearanceCount > 0, initialDrc: pcb.drc, recovery: placementRepair }, routing: { requestedNets: routing.requestedNets, beforeDrc: routing.beforeDrc, afterDrc: routing.afterDrc, trackCount: routing.afterTrackCount, viaCount: routing.afterViaCount }, manufacturing: { drc: exportResult.drc, artifacts: artifactRecords }, productionReady: false };
    const evidencePath = path.join(outDir, 'evidence.json'); fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n');
    const diffResult = spawnSync(process.execPath, [path.resolve('scripts/compare-case-c-netlists.js'), runtimeBaselinePath, evidencePath], { encoding: 'utf8', windowsHide: true });
    if (diffResult.status !== 0) throw new Error('Netlist allow-list comparison failed: ' + (diffResult.stderr || diffResult.stdout).slice(-3000));
    evidence.diff = JSON.parse(diffResult.stdout); fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n');
    log.finishedAt = new Date().toISOString(); log.status = 'manufacturing_exported'; log.evidence = evidencePath; log.productionReady = false; save();
    process.stdout.write(JSON.stringify({ status: log.status, runDirectory: outDir, evidence: evidencePath, edaVersion: log.eda.version }, null, 2) + '\n');
  } catch (error) {
    log.finishedAt = new Date().toISOString(); log.status = 'failed'; log.error = error.message; save();
    process.stderr.write(JSON.stringify({ status: 'failed', runDirectory: outDir, error: error.message }, null, 2) + '\n'); process.exitCode = 1;
  }
}
try { main(); } catch (error) { process.stderr.write(JSON.stringify({ status: 'unavailable', error: error.message }, null, 2) + '\n'); process.exitCode = 2; }
