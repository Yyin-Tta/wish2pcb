// Removes the documents one run created inside its wish2pcb scratch project, so a failed run leaves the project
// empty and a later run can reuse it. Only the documents named in the arguments are touched.
const SCRATCH_NAME = /^wish2pcb [A-Za-z0-9_ -]{1,40} [0-9a-z]{8}$/;
const { projectId, schematicUuids, pcbUuids, boardNames, thenOpenProjectUuid } = __CLI__.args ?? {};
const isList = value => Array.isArray(value) && value.every(item => typeof item === 'string' && item);
if (typeof projectId !== 'string' || !projectId || !isList(schematicUuids) || !isList(pcbUuids) || !isList(boardNames)) {
  throw new Error('args.projectId and the schematicUuids, pcbUuids and boardNames arrays are required');
}
// After wiping, the window can go back to the project it was on before the run.
if (thenOpenProjectUuid !== undefined && (typeof thenOpenProjectUuid !== 'string' || thenOpenProjectUuid === projectId)) throw new Error('args.thenOpenProjectUuid must be the UUID of another project');
if (![schematicUuids, pcbUuids, boardNames].some(list => list.length)) throw new Error('nothing to wipe');

const current = await eda.dmt_Project.getCurrentProjectInfo();
if (current?.uuid !== projectId) throw new Error('current project identity mismatch');
if (typeof current.friendlyName !== 'string' || !SCRATCH_NAME.test(current.friendlyName)) {
  throw new Error('refusing to wipe documents in a project that is not a wish2pcb scratch project');
}

// Close exactly the tabs of these documents (tab ids start with the document UUID); nothing else is touched.
const documents = new Set(pcbUuids);
for (const uuid of schematicUuids) {
  for (const page of (await eda.dmt_Schematic.getSchematicInfo(uuid))?.page ?? []) documents.add(page.uuid);
}
const tabs = [];
(function walk(node) {
  if (node?.tabs) tabs.push(...node.tabs);
  for (const child of node?.children ?? []) walk(child);
})(await eda.dmt_EditorControl.getSplitScreenTree());
const closedTabs = [];
for (const tab of tabs) {
  const id = String(tab?.id ?? tab?.tabId ?? '');
  if (!documents.has(id.split('@')[0])) continue;
  closedTabs.push({ tab: id, ok: await eda.dmt_EditorControl.closeDocument(id) });
}

// Deleting a board only removes the grouping; its schematic and PCB have to be deleted themselves.
const deleted = { boards: [], pcbs: [], schematics: [] };
for (const name of boardNames) deleted.boards.push({ name, returned: await eda.dmt_Board.deleteBoard(name) });
for (const uuid of pcbUuids) deleted.pcbs.push({ uuid, returned: await eda.dmt_Pcb.deletePcb(uuid) });
for (const uuid of schematicUuids) deleted.schematics.push({ uuid, returned: await eda.dmt_Schematic.deleteSchematic(uuid) });
await eda.dmt_Project.waitForReady(projectId, 60000);

// What the delete calls returned is not evidence; read the project tree back instead.
const boards = (await eda.dmt_Board.getAllBoardsInfo()) ?? [];
const pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) ?? [];
const remaining = {
  boards: boardNames.filter(name => boards.some(board => board.name === name)),
  pcbs: pcbUuids.filter(uuid => pcbs.some(pcb => pcb.uuid === uuid)),
  // getSchematicInfo returns undefined for a schematic that no longer exists.
  schematics: [],
};
for (const uuid of schematicUuids) if (await eda.dmt_Schematic.getSchematicInfo(uuid)) remaining.schematics.push(uuid);
const empty = !remaining.boards.length && !remaining.pcbs.length && !remaining.schematics.length;
// With the project handed back, the window goes back to the project it was on before the run. The editor now and
// then refuses right after the deletions, so it is tried a few times. A refusal is reported, not raised: the
// documents are gone either way, and raising made a real run record its emptied project as not emptied.
let windowRestoredTo = null;
let windowRestoreError = null;
if (empty && typeof thenOpenProjectUuid === 'string') {
  for (let attempt = 0; attempt < 3 && !windowRestoredTo; attempt += 1) {
    if (attempt) await new Promise(resolve => eda.sys_Timer.setTimeoutTimer('wish2pcb-window-back-' + Date.now().toString(36), 1500, resolve));
    try {
      windowRestoredTo = (await eda.dmt_Project.openProject(thenOpenProjectUuid)) ? thenOpenProjectUuid : null;
    } catch (error) {
      windowRestoreError = String(error?.message ?? error);
    }
  }
  windowRestoreError ??= windowRestoredTo ? null : 'openProject returned false for the project the window was on before the run';
}
return {
  projectId,
  friendlyName: current.friendlyName,
  closedTabs,
  deleted,
  remaining,
  empty,
  windowRestoredTo,
  windowRestoreError,
};
