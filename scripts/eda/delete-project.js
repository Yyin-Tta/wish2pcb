// Deletes one wish2pcb scratch project and proves the result by reading the project back. Deletion cannot be
// undone, so anything that does not carry the Agent's own scratch name is refused here, in the editor.
const SCRATCH_NAME = /^wish2pcb [A-Za-z0-9_ -]{1,40} [0-9a-z]{8}$/;
const projectUuid = __CLI__.args?.projectUuid;
if (typeof projectUuid !== 'string' || !/^[0-9a-f]{32}$/.test(projectUuid)) throw new Error('args.projectUuid must be a project UUID');

const before = await eda.dmt_Project.getProjectInfo(projectUuid);
if (before === undefined) return { projectUuid, friendlyName: null, deleteReturned: null, deleted: true, alreadyGone: true };
if (typeof before.friendlyName !== 'string' || !SCRATCH_NAME.test(before.friendlyName)) {
  throw new Error('refusing to delete a project that is not a wish2pcb scratch project: ' + String(before.friendlyName));
}
const deleteReturned = await eda.dmt_Project.deleteProject(projectUuid);
await new Promise(resolve => eda.sys_Timer.setTimeoutTimer('wish2pcb-delete-project-verify-' + projectUuid.slice(0, 8), 1500, resolve));
// The project tree refreshes asynchronously; an unchanged readback means the project is still there.
const after = await eda.dmt_Project.getProjectInfo(projectUuid);
return {
  projectUuid,
  friendlyName: before.friendlyName,
  deleteReturned,
  deleted: after === undefined,
  ...(after === undefined ? {} : { stillThere: { friendlyName: after.friendlyName ?? null } }),
  clientVersion: eda.sys_Environment.getEditorCurrentVersion(),
};
