const nonce = Date.now().toString(36);
const friendlyName = 'wish2pcb Case A Agent ' + nonce;
const projectName = 'wish2pcb-case-a-agent-' + nonce;
const teams = await eda.dmt_Team.getAllTeamsInfo();
const personalTeam = teams.find(team => team.name === 'Personal');
if (!personalTeam?.uuid) throw new Error('could not resolve the Personal team for scratch project creation');

let projectUuid = await eda.dmt_Project.createProject(
  friendlyName,
  projectName,
  personalTeam.uuid,
  undefined,
  'Scratch prototype: USB-C 5V sink, 3.3V low-current red LED. Not production verified.'
);
let recoveredFromProjectTree = false;
if (!projectUuid) {
  await new Promise(resolve => eda.sys_Timer.setTimeoutTimer('wish2pcb-project-reconcile-' + nonce, 1500, resolve));
  const projectUuids = await eda.dmt_Project.getAllProjectsUuid(personalTeam.uuid);
  const matches = [];
  for (const uuid of projectUuids) {
    const project = await eda.dmt_Project.getProjectInfo(uuid);
    if (project?.friendlyName === friendlyName) matches.push(project.uuid);
  }
  if (matches.length !== 1) {
    throw new Error('createProject returned no project UUID; project tree reconciliation found ' + matches.length + ' exact matches (projectName=' + projectName + ')');
  }
  projectUuid = matches[0];
  recoveredFromProjectTree = true;
}
const opened = await eda.dmt_Project.openProject(projectUuid);
if (!opened) throw new Error('openProject failed for scratch project ' + projectUuid);
if (!(await eda.dmt_Project.waitForReady(projectUuid, 60000))) {
  throw new Error('scratch project did not become ready');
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
  friendlyName,
  recoveredFromProjectTree,
  schematicUuid,
  schematicName: schematic.name,
  page: schematic.page[0],
  parentBoardName: schematic.parentBoardName ?? null,
  status: 'scratch_created_empty_schematic',
};
