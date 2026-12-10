'use strict';

const args = __CLI__.args ?? {};
const { projectId, schematicUuid, expectedNetlist } = args;
if (![projectId, schematicUuid].every(value => typeof value === 'string' && value)) {
  throw new Error('projectId and schematicUuid are required');
}
if (!expectedNetlist || typeof expectedNetlist !== 'object' || Object.keys(expectedNetlist).length === 0) {
  throw new Error('expectedNetlist must be compiled from a validated design IR.');
}

const info = await eda.dmt_Schematic.getSchematicInfo(schematicUuid);
if (!info?.page?.length) throw new Error(`schematic not found: ${schematicUuid}`);
const page = info.page[0];
const tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) {
  throw new Error('document open/readiness failed');
}
const consistency = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 120000 });
if (!consistency?.ok) throw new Error(`consistency barrier failed: ${JSON.stringify(consistency)}`);

const netlist = JSON.parse(await eda.sch_Netlist.getNetlist('JLCEDA'));
const components = Object.values(netlist.components ?? {});
const byRef = Object.fromEntries(components.map(component => [
  component.props?.Designator ?? component.designator ?? '?', component,
]));
const expected = expectedNetlist;
const checks = [];
for (const [ref, pins] of Object.entries(expected)) {
  const component = byRef[ref];
  for (const [pin, expectedNet] of Object.entries(pins)) {
    const actualNet = component?.pinInfoMap?.[pin]?.net ?? '';
    checks.push({ ref, pin, expected: expectedNet, actual: actualNet, ok: actualNet === expectedNet });
  }
}
// The netlist as the EDA built it, pin by pin: the user's requirements are checked against this readback.
const netlistReadback = Object.fromEntries(components.map(component => [component.props?.Designator ?? component.designator ?? '?',
  Object.fromEntries(Object.entries(component.pinInfoMap ?? {}).map(([pin, info]) => [pin, info?.net ?? '']))]));
const actualRefs = components.map(component => component.props?.Designator ?? component.designator ?? '?').sort();
const expectedRefs = Object.keys(expected).sort();
const componentSetCheck = { expected: expectedRefs, actual: actualRefs, unknownDesignators: actualRefs.filter(ref => ref === '?'), ok: actualRefs.every(ref => ref !== '?') && expectedRefs.length === actualRefs.length && expectedRefs.every((ref, index) => ref === actualRefs[index]) };
const violations = await eda.sch_Drc.check(true, false, true);
const saved = await eda.sch_Document.save();
if (!saved) throw new Error('save returned false');
const persisted = await eda.sch_SourceDocument.waitForPersistReady({ projectId, timeoutMs: 120000 });
if (!persisted?.ok) throw new Error(`persist failed: ${JSON.stringify(persisted?.error)}`);

return {
  projectId,
  schematicUuid,
  pageUuid: page.uuid,
  tabId,
  consistency,
  componentDesignators: Object.keys(byRef),
  netlist: netlistReadback,
  componentSetCheck,
  connectionChecks: {
    total: checks.length,
    passed: checks.filter(check => check.ok).length,
    failed: checks.filter(check => !check.ok).length,
  },
  failures: checks.filter(check => !check.ok),
  drc: { count: Array.isArray(violations) ? violations.length : null, violations },
  saved,
  persisted: { ok: persisted.ok, value: persisted.value },
  scope: { schematicOnly: true, pcbCreated: false, manufacturingExports: false, productionReady: false },
};
