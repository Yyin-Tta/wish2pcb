const ver = eda.sys_Environment.getEditorCurrentVersion();
const projUuid = await eda.dmt_Project.createProject('wish2pcb-spike', 'wish2pcb-spike-' + Date.now().toString(36), undefined, undefined, 'wish2pcb 链路试验工程，可删除');
if (!projUuid) throw new Error('createProject failed');
const opened = await eda.dmt_Project.openProject(projUuid);
await eda.dmt_Project.waitForReady(projUuid, 60000);
const ids = ['C6186', 'C15850', 'C14663', 'C2286', 'C21190'];
const devs = await eda.lib_Device.getByLcscIds(ids);
return { ver, projUuid, opened, devs: (devs || []).map(d => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v).slice(0, 100) : v]))) };
