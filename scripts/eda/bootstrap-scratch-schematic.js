// Creates the scratch project and empty schematic one EDA execution writes into, or reuses an empty scratch
// project an earlier failed run left behind (this client cannot delete projects).
const SCRATCH_NAME = /^wish2pcb [A-Za-z0-9_ -]{1,40} [0-9a-z]{8}$/;
const args = __CLI__.args ?? {};
const label = String(args.label ?? 'design').trim();
if (!/^[A-Za-z0-9_ -]{1,40}$/.test(label)) throw new Error('args.label must be 1-40 letters, digits, spaces, or dashes');
const nonce = Date.now().toString(36).padStart(8, '0').slice(-8);
const friendlyName = 'wish2pcb ' + label + ' ' + nonce;
const reuseProjectUuid = args.reuseProjectUuid;
// The project the window is on before this run opens its own. A failed run puts the window back on it, and a
// successful one leaves for it once so that the delivered board can be reopened and read again.
const previousProjectUuid = (await eda.dmt_Project.getCurrentProjectInfo())?.uuid ?? null;

// A fresh project holds one empty board the editor creates on its own. Anything else in the project came from
// an earlier run that did not clean up, so the project is not reused and nothing in it is touched.
const isFresh = async () => {
  const boards = (await eda.dmt_Board.getAllBoardsInfo()) ?? [];
  const boardSchematics = new Set(boards.map(board => board.schematic?.uuid).filter(Boolean));
  const boardPcbs = new Set(boards.map(board => board.pcb?.uuid).filter(Boolean));
  const schematics = (await eda.dmt_Schematic.getAllSchematicsInfo()) ?? [];
  const pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) ?? [];
  return boards.length <= 1 && schematics.every(schematic => boardSchematics.has(schematic.uuid)) && pcbs.every(pcb => boardPcbs.has(pcb.uuid));
};

let projectUuid = null;
let reused = false;
let reuseSkipped = null;
let recoveredFromProjectTree = false;
if (reuseProjectUuid !== undefined) {
  if (typeof reuseProjectUuid !== 'string' || !/^[0-9a-f]{32}$/.test(reuseProjectUuid)) throw new Error('args.reuseProjectUuid must be a project UUID');
  const known = await eda.dmt_Project.getProjectInfo(reuseProjectUuid);
  if (!known) reuseSkipped = 'the project no longer exists';
  else if (typeof known.friendlyName !== 'string' || !SCRATCH_NAME.test(known.friendlyName)) reuseSkipped = 'the project is not a wish2pcb scratch project';
  else {
    const opened = await eda.dmt_Project.openProject(reuseProjectUuid);
    if (!opened || !(await eda.dmt_Project.waitForReady(reuseProjectUuid, 60000))) reuseSkipped = 'the project did not open';
    else if (!(await isFresh())) reuseSkipped = 'the project holds documents from an earlier run';
    else {
      projectUuid = reuseProjectUuid;
      reused = true;
    }
  }
}

if (!projectUuid) {
  const teams = await eda.dmt_Team.getAllTeamsInfo();
  const personalTeam = teams.find(team => team.name === 'Personal');
  if (!personalTeam?.uuid) throw new Error('could not resolve the Personal team for scratch project creation');

  projectUuid = await eda.dmt_Project.createProject(friendlyName);
  if (!projectUuid) {
    // The client creates the project but now and then answers without its UUID, and the team's project list is
    // not readable at once (it answers undefined): read the tree again until it answers, then match the name.
    const matches = [];
    for (let attempt = 0; attempt < 5 && matches.length !== 1; attempt += 1) {
      await new Promise(resolve => eda.sys_Timer.setTimeoutTimer('wish2pcb-project-reconcile-' + nonce, 1500, resolve));
      const projectUuids = await eda.dmt_Project.getAllProjectsUuid(personalTeam.uuid);
      matches.length = 0;
      for (const uuid of Array.isArray(projectUuids) ? projectUuids : []) {
        const project = await eda.dmt_Project.getProjectInfo(uuid);
        if (project?.friendlyName === friendlyName) matches.push(project.uuid);
      }
    }
    if (matches.length !== 1) {
      throw new Error('createProject returned no project UUID; project tree reconciliation found ' + matches.length + ' exact matches (friendlyName=' + friendlyName + '). Check that the editor is still signed in to the online account.');
    }
    projectUuid = matches[0];
    recoveredFromProjectTree = true;
  }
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
  // A reused project keeps the name it was created with; renaming is not available on this client.
  friendlyName: (await eda.dmt_Project.getProjectInfo(projectUuid))?.friendlyName ?? friendlyName,
  reused,
  reuseSkipped,
  previousProjectUuid,
  recoveredFromProjectTree,
  schematicUuid,
  schematicName: schematic.name,
  page: schematic.page[0],
  parentBoardName: schematic.parentBoardName ?? null,
  status: 'scratch_created_empty_schematic',
};
