const friendlyName = 'wish2pcb Case A Draft';
const projectName = 'wish2pcb-case-a-' + Date.now().toString(36);
const projectUuid = await eda.dmt_Project.createProject(
  friendlyName,
  projectName,
  undefined,
  undefined,
  'Scratch prototype: USB-C 5V sink, 3.3V low-current red LED. Not production verified.'
);
if (!projectUuid) throw new Error('createProject returned no project UUID');
const opened = await eda.dmt_Project.openProject(projectUuid);
if (!opened) throw new Error('openProject failed for new scratch project ' + projectUuid);
if (!(await eda.dmt_Project.waitForReady(projectUuid, 60000))) {
  throw new Error('new scratch project did not become ready');
}
const schematicUuid = await eda.dmt_Schematic.createSchematic();
if (!schematicUuid) throw new Error('createSchematic failed');
if (!(await eda.dmt_Project.waitForReady(projectUuid, 60000))) {
  throw new Error('project tree did not refresh after schematic creation');
}
const schematic = await eda.dmt_Schematic.getSchematicInfo(schematicUuid);
if (!schematic?.page?.length) throw new Error('new schematic page did not read back');
return {
  projectUuid,
  projectName,
  schematicUuid,
  schematicName: schematic.name,
  page: schematic.page[0],
  parentBoardName: schematic.parentBoardName ?? null,
  status: 'scratch_created_empty_schematic',
};
