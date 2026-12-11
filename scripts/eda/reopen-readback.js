// Reopens a delivered board the way a user gets it and reads its schematic netlist again, so a design that did
// not survive the save is caught before the run calls it delivered. Opening a project that is already open does
// not reload it, so the window first goes to another project when there is one. Nothing is written or saved.
const args = __CLI__.args ?? {};
const { projectId, schematicUuid, viaProjectUuid, expectedNetlist, pcbUuid } = args;
if (typeof projectId !== 'string' || !projectId || typeof schematicUuid !== 'string' || !schematicUuid) throw new Error('projectId and schematicUuid are required');
if (!(viaProjectUuid === null || viaProjectUuid === undefined || (typeof viaProjectUuid === 'string' && viaProjectUuid)) || viaProjectUuid === projectId) throw new Error('viaProjectUuid must be null or the UUID of another project');
if (!expectedNetlist || typeof expectedNetlist !== 'object' || Array.isArray(expectedNetlist) || Object.keys(expectedNetlist).length === 0) throw new Error('expectedNetlist must be compiled from a validated design IR');

if (!(pcbUuid === null || pcbUuid === undefined || (typeof pcbUuid === 'string' && pcbUuid))) throw new Error('pcbUuid must be null or the UUID of the PCB');

// The window first leaves for another project, so that coming back loads the board from what was saved: the
// project it was on before the run, or else any other project the Agent named. Only such a project is opened.
let leftFor = typeof viaProjectUuid === 'string' && viaProjectUuid ? viaProjectUuid : null;
if (!leftFor) {
  const teams = await eda.dmt_Team.getAllTeamsInfo();
  const personal = teams.find(team => team.name === 'Personal');
  for (const uuid of personal ? (await eda.dmt_Project.getAllProjectsUuid(personal.uuid)) ?? [] : []) {
    if (uuid === projectId) continue;
    const info = await eda.dmt_Project.getProjectInfo(uuid);
    if (typeof info?.friendlyName === 'string' && info.friendlyName.startsWith('wish2pcb ')) { leftFor = uuid; break; }
  }
}
let reloaded = false;
let viaError = null;
if (leftFor) {
  // The other project may have been deleted since; the board is then read again without being reloaded, and that is reported.
  if (await eda.dmt_Project.openProject(leftFor)) {
    if (await eda.dmt_Project.waitForReady(leftFor, 60000)) {
      await new Promise(resolve => eda.sys_Timer.setTimeoutTimer('wish2pcb-reopen-' + Date.now().toString(36), 1500, resolve));
      reloaded = true;
    } else viaError = 'the project to leave for did not become ready';
  } else viaError = 'the project to leave for could not be opened';
}
if (!(await eda.dmt_Project.openProject(projectId))) throw new Error('could not open the delivered project again');
if (!(await eda.dmt_Project.waitForReady(projectId, 60000))) throw new Error('the delivered project did not become ready');
const info = await eda.dmt_Schematic.getSchematicInfo(schematicUuid);
if (info?.parentProjectUuid !== projectId || !info.page?.length) throw new Error('the delivered schematic is no longer in its project');
const tabId = await eda.dmt_EditorControl.openDocument(info.page[0].uuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) throw new Error('the delivered schematic page did not open');
if (!(await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 120000 }))?.ok) throw new Error('the delivered schematic page did not settle');

const netlist = JSON.parse(await eda.sch_Netlist.getNetlist('JLCEDA'));
const components = Object.values(netlist.components ?? {});
const byRef = Object.fromEntries(components.map(component => [component.props?.Designator ?? component.designator ?? '?', component]));
const checks = [];
for (const [ref, pins] of Object.entries(expectedNetlist)) {
  const component = byRef[ref];
  for (const [pin, expectedNet] of Object.entries(pins)) {
    const actualNet = component?.pinInfoMap?.[pin]?.net ?? '';
    checks.push({ ref, pin, expected: expectedNet, actual: actualNet, ok: actualNet === expectedNet });
  }
}
const actualRefs = components.map(component => component.props?.Designator ?? component.designator ?? '?').sort();
const expectedRefs = Object.keys(expectedNetlist).sort();
const componentSetCheck = { expected: expectedRefs, actual: actualRefs, unknownDesignators: actualRefs.filter(ref => ref === '?'), ok: actualRefs.every(ref => ref !== '?') && expectedRefs.length === actualRefs.length && expectedRefs.every((ref, index) => ref === actualRefs[index]) };
const violations = await eda.sch_Drc.check(true, false, true);
// The PCB is read again too: a board whose copper did not survive the save is not a board.
let pcbDrc = null;
if (typeof pcbUuid === 'string' && pcbUuid) {
  const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
  if (!pcbTab || !(await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 60000))) throw new Error('the delivered PCB did not open');
  const pcbViolations = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
  pcbDrc = { state: pcbViolations?.state ?? null, totalCount: pcbViolations?.totalCount ?? null, groups: pcbViolations?.groups ?? null, violations: (pcbViolations?.violations ?? []).slice(0, 20) };
}
return {
  projectId,
  schematicUuid,
  // false when there was no other project to leave for: the page was then not loaded from what was saved.
  reloaded,
  leftFor,
  viaError,
  netlist: Object.fromEntries(components.map(component => [component.props?.Designator ?? component.designator ?? '?',
    Object.fromEntries(Object.entries(component.pinInfoMap ?? {}).map(([key, pin]) => [String(pin.number ?? key), pin?.net ?? '']))])),
  componentSetCheck,
  connectionChecks: {
    total: checks.length,
    passed: checks.filter(check => check.ok).length,
    failed: checks.filter(check => !check.ok).length,
  },
  failures: checks.filter(check => !check.ok),
  drc: { count: Array.isArray(violations) ? violations.length : null, violations },
  pcbDrc,
  clientVersion: eda.sys_Environment.getEditorCurrentVersion(),
};
