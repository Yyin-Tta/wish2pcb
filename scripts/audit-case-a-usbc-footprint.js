const fs = require('node:fs');
const evidencePath = 'docs/evidence/case-a-usbc-footprint-2026-12-08.json';
const evidence = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
const device = evidence.devices?.find(item => item.partNumber === 'C55111723');
if (!device) throw new Error('C55111723 geometry missing');
const pads = device.footprintPads;
const byNumber = Object.fromEntries(pads.map(p => [p.padNumber, p]));
const milPerMm = 39.37;
const mm = value => value / milPerMm;
const checks = [];
function check(name, actual, expected, tolerance = 0.06) {
  checks.push({ name, actualMm: Number(actual.toFixed(4)), expectedMm: expected, toleranceMm: tolerance, passed: Math.abs(actual - expected) <= tolerance });
}
check('signal row center spacing', mm(Math.abs(byNumber.A1.y - byNumber.B1.y)), 1.4);
check('outer signal pad span', mm(Math.abs(byNumber.A1.x - byNumber.A12.x)), 6.5);
check('4.60 mm reference span', mm(Math.abs(byNumber.A4.x - byNumber.A9.x)), 4.6);
check('2.70 mm reference span', mm(Math.abs(byNumber.A5.x - byNumber.A8.x)), 2.7);
check('mounting pad center span X', mm(Math.abs(byNumber['1'].x - byNumber['3'].x)), 4.0);
check('mounting pad center span Y', mm(Math.abs(byNumber['1'].y - byNumber['4'].y)), 3.86);
for (const id of ['1', '2', '3', '4']) {
  const pad = byNumber[id];
  check(`mounting pad ${id} narrow dimension`, mm(Math.min(pad.width, pad.height)), 0.9, 0.03);
  check(`mounting pad ${id} long dimension`, mm(Math.max(pad.width, pad.height)), 1.8, 0.03);
}
for (const id of ['A1','A4','A5','A6','A7','A8','A9','A12','B12','B9','B8','B7','B6','B5','B4','B1']) {
  const pad = byNumber[id];
  check(`signal pad ${id} diameter`, mm(Math.max(pad.width,pad.height)), 0.7, 0.03);
}
const result = {
  date: '2026-12-08',
  edaVersion: '4.1.126',
  dateFromSourceEvidence: evidence.date ?? null,
  edaVersion: evidence.edaVersion,
  partNumber: device.partNumber,
  manufacturerPart: 'LAIL-TYPE-C-16PIN-02Y-ZC',
  source: 'https://item.szlcsc.com/datasheet/LAIL-TYPE-C-16PIN-02Y-ZC/58802398.html',
  comparisonBasis: 'LAILAN manufacturer drawing, revision A, recommended PCB layout; values transcribed from the supplier-hosted PDF and compared to current JLCEDA library footprint pad geometry.',
  unitConversion: 'EDA geometry in mil; 1 mm = 39.37 mil.',
  totalChecks: checks.length,
  passed: checks.filter(item=>item.passed).length,
  failed: checks.filter(item=>!item.passed),
  checks,
  limitations: [
    'This checks pad center spans and pad sizes, not copper clearances, board edge position, connector body courtyard, insertion keepout, or final shell orientation.',
    'Supplier drawing indicates the mating opening is on the 10.0 mm body side; footprint-library mechanical outline was not yet audited.',
    'This is a dimensional cross-check, not a fabrication or fit test.'
  ]
};
if (result.failed.length) throw new Error(JSON.stringify(result.failed));
console.log(JSON.stringify(result, null, 2));
