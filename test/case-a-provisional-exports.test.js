const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const evidence = path.join(root, 'docs', 'evidence');
const manifest = JSON.parse(fs.readFileSync(path.join(evidence, 'case-a-provisional-exports-2026-12-08.json'), 'utf8'));

function zipEntryNames(buffer) {
  const names = [];
  for (let i = 0; i + 46 <= buffer.length; i++) {
    if (buffer.readUInt32LE(i) !== 0x02014b50) continue;
    const nameLength = buffer.readUInt16LE(i + 28);
    const extraLength = buffer.readUInt16LE(i + 30);
    const commentLength = buffer.readUInt16LE(i + 32);
    names.push(buffer.subarray(i + 46, i + 46 + nameLength).toString('utf8'));
    i += 45 + nameLength + extraLength + commentLength;
  }
  return names;
}

test('Case A provisional CLI exports exist, match evidence hashes, and contain expected manufacturing data', () => {
  assert.equal(manifest.scope.validatedForManufacture, false);
  assert.equal(manifest.scope.connectorEdgeFitVerified, false);
  assert.match(manifest.warning, /do not fabricate/i);

  const files = Object.fromEntries(manifest.artifacts.map(item => [path.basename(item.path), item]));
  assert.deepEqual(Object.keys(files).sort(), [
    'case-a-bom.csv',
    'case-a-gerber.zip',
    'case-a-pick-and-place.tsv',
  ].sort());

  for (const artifact of manifest.artifacts) {
    const file = path.join(root, artifact.path);
    const bytes = fs.readFileSync(file);
    assert.equal(bytes.length, artifact.bytes, `${artifact.path} byte count`);
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), artifact.sha256, `${artifact.path} hash`);
  }

  const gerber = fs.readFileSync(path.join(evidence, 'case-a-provisional', 'case-a-gerber.zip'));
  const entries = zipEntryNames(gerber);
  assert.ok(entries.includes('Gerber_TopLayer.GTL'));
  assert.ok(entries.includes('Gerber_BottomLayer.GBL'));
  assert.ok(entries.includes('Gerber_BoardOutlineLayer.GKO'));
  assert.ok(entries.includes('Drill_PTH_Through.DRL'));

  const bomBytes = fs.readFileSync(path.join(evidence, 'case-a-provisional', 'case-a-bom.csv'));
  assert.deepEqual([...bomBytes.subarray(0, 2)], [0xff, 0xfe]);
  const bom = bomBytes.subarray(2).toString('utf16le');
  const bomRows = bom.trim().split(/\r?\n/).slice(1).map(line => line.split('\t'));
  const bomQuantities = bomRows.map(columns => Number(columns[1]));
  assert.equal(bomQuantities.reduce((sum, quantity) => sum + quantity, 0), 8);

  const pnpBytes = fs.readFileSync(path.join(evidence, 'case-a-provisional', 'case-a-pick-and-place.tsv'));
  assert.deepEqual([...pnpBytes.subarray(0, 2)], [0xff, 0xfe]);
  const pnpRows = pnpBytes.subarray(2).toString('utf16le').trim().split(/\r?\n/);
  assert.equal(pnpRows.length - 1, 8, 'one placement row per component');
});


test('Case A provisional outline contains every live footprint bbox but does not claim connector fit', () => {
  const audit = JSON.parse(fs.readFileSync(path.join(evidence, 'case-a-board-containment-2026-12-08.json'), 'utf8'));
  assert.equal(audit.componentCount, 8);
  assert.ok(audit.components.every(component => component.fullyInside));
  assert.equal(audit.frame?.status, 'provisional');
  const connector = audit.components.find(component => component.ref === 'J1');
  assert.ok(connector);
  assert.equal(connector.model3d.assigned, false);
  assert.ok(connector.frameClearanceMil.top > 0);
});
