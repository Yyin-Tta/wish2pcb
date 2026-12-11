'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ACTION_CONTRACTS, createEdaActions } = require('../src/eda-actions');

// A repository-wide move once left every action pointing at the next action's script, so each action is pinned
// to its script together with something only that script reads or calls.
test('every editor action runs the script that handles the arguments the action validates', () => {
  const expected = {
    readLibraryFootprints: ['read-library-geometry.js', 'partNumbers'],
    createScratchSchematic: ['bootstrap-scratch-schematic.js', 'reuseProjectUuid'],
    wipeProjectDocuments: ['wipe-project-documents.js', 'schematicUuids'],
    deleteProject: ['delete-project.js', 'deleteProject'],
    populateSchematic: ['populate-schematic.js', 'converge'],
    resetPcb: ['reset-pcb.js', 'pcb_PrimitiveLine'],
    verifySchematic: ['verify-schematic.js', 'netlistReadback'],
    createPcbFromSchematic: ['create-pcb.js', 'importChanges'],
    placePcbComponents: ['place-pcb-components.js', 'placements'],
    createPcbOutline: ['create-pcb-outline.js', 'expectedComponentCount'],
    routePcb: ['route-pcb.js', 'expectedConnectionGroups'],
    exportManufacturing: ['export-manufacturing.js', 'getGerberFile'],
    reopenReadback: ['reopen-readback.js', 'reloaded'],
  };
  assert.deepEqual(Object.keys(ACTION_CONTRACTS).filter(id => ACTION_CONTRACTS[id].surface === 'editor'), Object.keys(expected));
  for (const [id, [script, marker]] of Object.entries(expected)) {
    const source = fs.readFileSync(ACTION_CONTRACTS[id].script, 'utf8');
    assert.equal(path.basename(ACTION_CONTRACTS[id].script), script, `${id} runs the wrong script`);
    assert.ok(source.includes(marker), `${script} does not handle ${marker}`);
  }
});

// Only projects the Agent named itself may be reused, emptied, or deleted. The three scripts that decide this
// run inside the editor, where they cannot import a shared constant, so they have to carry the same name rule.
test('the scripts that reuse, empty, or delete a scratch project all recognise exactly the names the bootstrap creates', () => {
  const [create, ...guards] = ['createScratchSchematic', 'wipeProjectDocuments', 'deleteProject'].map(id => fs.readFileSync(ACTION_CONTRACTS[id].script, 'utf8'));
  const rule = /const SCRATCH_NAME = (\/.*\/);/.exec(create)?.[1];
  assert.equal(rule, '/^wish2pcb [A-Za-z0-9_ -]{1,40} [0-9a-z]{8}$/');
  for (const [index, source] of guards.entries()) {
    assert.ok(source.includes(`const SCRATCH_NAME = ${rule};`), `${index} guard script names scratch projects differently`);
    assert.ok(create.includes(".padStart(8, '0').slice(-8)"), 'the nonce has to stay 8 characters for the name rule to hold');
  }
  const names = Function('name', `return ${rule}.test(name)`);
  assert.equal(names('wish2pcb design mxh65axo'), true);
  assert.equal(names('wish2pcb ESP32-C3 SHT30 mxhd1kn8'), true);
  for (const foreign of ['IMX415相机(换接口)_v2_2026-06-02', 'wish2pcb', 'wish2pcb design', 'wish2pcb design mxh65axo extra', 'my wish2pcb design mxh65axo']) assert.equal(names(foreign), false, foreign);
});

// A real run stopped at its bootstrap: the client had created the scratch project but answered createProject
// without its UUID, and the team's project list was not readable at once (undefined), which reached the run as
// an unrelated TypeError. The project then stayed behind, empty, and the run was over.
test('when the client creates the scratch project but answers without its UUID, the bootstrap finds it by name once the project list answers', async () => {
  const source = fs.readFileSync(ACTION_CONTRACTS.createScratchSchematic.script, 'utf8');
  let created = null;
  let listings = 0;
  const projects = { other: { uuid: 'other', friendlyName: 'IMX415相机' } };
  const eda = {
    dmt_Project: {
      getCurrentProjectInfo: async () => ({ uuid: 'previous' }),
      createProject: async name => { created = name; projects.new = { uuid: 'new', friendlyName: name }; return undefined; },
      getAllProjectsUuid: async () => { listings += 1; return listings < 3 ? undefined : Object.keys(projects); },
      getProjectInfo: async uuid => projects[uuid],
      openProject: async () => true,
      waitForReady: async () => true,
    },
    dmt_Team: { getAllTeamsInfo: async () => [{ name: 'Personal', uuid: 'team' }] },
    dmt_Schematic: { createSchematic: async () => 's1', getSchematicInfo: async () => ({ name: 'SCH', page: [{ name: 'PAGE', uuid: 'pg1' }] }) },
    sys_Timer: { setTimeoutTimer: (_name, _ms, resolve) => resolve() },
  };
  const bootstrap = Function('eda', '__CLI__', `return (async function () {\n${source}\n})()`);
  const recovered = await bootstrap(eda, { args: { label: 'design' } });
  assert.deepEqual([recovered.projectUuid, recovered.friendlyName, recovered.recoveredFromProjectTree, recovered.previousProjectUuid], ['new', created, true, 'previous']);
  assert.equal(listings, 3);

  // A list that never answers is reported as what it is, instead of a TypeError.
  projects.new = undefined;
  const silent = { ...eda, dmt_Project: { ...eda.dmt_Project, getAllProjectsUuid: async () => undefined } };
  await assert.rejects(bootstrap(silent, { args: { label: 'design' } }), /createProject returned no project UUID; project tree reconciliation found 0 exact matches/);
});

// A real run stopped right after its schematic was written and verified: the PCB had been created, but read back
// at once it was not in the project tree yet. The script ran with the window on an otherwise sound design.
test('a new PCB that is not in the project tree at once is read again before the run gives up on it', async () => {
  const source = fs.readFileSync(ACTION_CONTRACTS.createPcbFromSchematic.script, 'utf8');
  const world = answer => {
    const reads = { count: 0, boards: 0 };
    const eda = {
      dmt_Project: { getCurrentProjectInfo: async () => ({ uuid: 'p1' }), waitForReady: async () => true },
      dmt_Schematic: { getSchematicInfo: async () => ({ parentProjectUuid: 'p1', page: [{ uuid: 'pg1' }] }) },
      dmt_Board: { getAllBoardsInfo: async () => [], createBoard: async () => { reads.boards += 1; throw new Error('stop here: the board is created only once the PCB reads back'); } },
      dmt_Pcb: { getAllPcbsInfo: async () => [], createPcb: async () => 'pcb1', getPcbInfo: async () => answer(reads) },
      sys_Timer: { setTimeoutTimer: (_name, _ms, resolve) => resolve() },
    };
    return { reads, eda };
  };
  const run = eda => Function('eda', '__CLI__', `return (async function () {\n${source}\n})()`)(eda, { args: { projectId: 'p1', schematicUuid: 's1' } });

  const late = world(reads => { reads.count += 1; return reads.count < 3 ? undefined : { parentProjectUuid: 'p1' }; });
  await assert.rejects(run(late.eda), /stop here/);
  assert.deepEqual(late.reads, { count: 3, boards: 1 });

  // A PCB that never reads back is still reported, after the tries, instead of a run that hangs on it.
  const never = world(reads => { reads.count += 1; return undefined; });
  await assert.rejects(run(never.eda), /new PCB failed project readback/);
  assert.deepEqual(never.reads, { count: 5, boards: 0 });
});

// A real revision was asked for while the window was on another board, as it is whenever a design run came in
// between: the delivered project's schematic did not read back, the run failed, and so did the restoring pass.
// The project tree only knows the project the window is on.
test('a revision opens the delivered project before it looks anything up', async () => {
  const source = fs.readFileSync(ACTION_CONTRACTS.populateSchematic.script, 'utf8');
  const opened = [];
  const eda = {
    dmt_Project: {
      getCurrentProjectInfo: async () => ({ uuid: opened.length ? 'target' : 'elsewhere' }),
      openProject: async uuid => { opened.push(uuid); return true; },
      waitForReady: async () => true,
    },
    // Only once its project is open does the schematic read back.
    dmt_Schematic: { getSchematicInfo: async () => (opened.length ? { parentProjectUuid: 'target', name: 'SCH', page: [{ name: 'P1', uuid: 'pg1' }] } : undefined) },
    dmt_EditorControl: { openDocument: async () => 'tab1', waitForDocumentReady: async () => true, activateDocument: async () => true },
    sch_Document: { waitForAllDocsConsistent: async () => ({ ok: true }) },
    sch_Netlist: { getNetlist: async () => JSON.stringify({ components: {} }) },
    lib_Device: { getByLcscIds: async () => { throw new Error('stop here: the lookup is as far as this test goes'); } },
  };
  const run = Function('eda', '__CLI__', `return (async function () {\n${source}\n})()`)(eda, {
    args: { projectId: 'target', schematicUuid: 's1', schematicName: 'SCH', pageName: 'P1', design: [{ ref: 'R1', part: 'C1', x: 100, y: 100, nets: { '1': 'A', '2': 'B' } }], converge: { expectBefore: null } },
  });
  await assert.rejects(run, /stop here/);
  assert.deepEqual(opened, ['target']);
});

// A real run's first attempt failed on its PCB, emptied its scratch project and then could not put the window back
// right after the deletions. The refusal was raised as if the wipe itself had failed: the emptied project was
// recorded as not emptied and left behind, and the next attempt opened another one.
test('emptying a scratch project is not undone by a window that will not go back at once', async () => {
  const source = fs.readFileSync(ACTION_CONTRACTS.wipeProjectDocuments.script, 'utf8');
  const world = answers => {
    const opened = [];
    const eda = {
      dmt_Project: { getCurrentProjectInfo: async () => ({ uuid: 'scratch', friendlyName: 'wish2pcb design mxh00000' }), waitForReady: async () => true, openProject: async uuid => { opened.push(uuid); return answers.shift() ?? true; } },
      dmt_Schematic: { getSchematicInfo: async () => undefined, deleteSchematic: async () => true },
      dmt_Pcb: { getAllPcbsInfo: async () => [], deletePcb: async () => true },
      dmt_Board: { getAllBoardsInfo: async () => [], deleteBoard: async () => true },
      dmt_EditorControl: { getSplitScreenTree: async () => ({}), closeDocument: async () => true },
      sys_Timer: { setTimeoutTimer: (_name, _ms, resolve) => resolve() },
    };
    return { opened, eda };
  };
  const run = eda => Function('eda', '__CLI__', `return (async function () {\n${source}\n})()`)(eda, { args: { projectId: 'scratch', schematicUuids: ['s1'], pcbUuids: [], boardNames: [], thenOpenProjectUuid: 'before' } });

  const reluctant = world([false, true]);
  const late = await run(reluctant.eda);
  assert.deepEqual([late.empty, late.windowRestoredTo, late.windowRestoreError, reluctant.opened], [true, 'before', null, ['before', 'before']]);

  // A window that stays put is reported; the project is still empty and can be handed to the next run.
  const refusing = world([false, false, false]);
  const stuck = await run(refusing.eda);
  assert.deepEqual([stuck.empty, stuck.windowRestoredTo, refusing.opened.length], [true, null, 3]);
  assert.match(stuck.windowRestoreError, /openProject returned false/);
});

// Outline polylines carry no net, so a lookup filtered by net name never returns them. The first real revision
// left two outlines on a board because both of these scripts used such a lookup.
test('the scripts that clear or create the outline find it by layer, never through a net filter', () => {
  for (const id of ['resetPcb', 'createPcbOutline']) {
    const source = fs.readFileSync(ACTION_CONTRACTS[id].script, 'utf8');
    assert.equal(source.includes("getAll('', 11)"), false, `${id} looks the outline up through a net filter`);
    assert.match(source, /pcb_PrimitivePolyline\.getAll\(\)/, `${id} has to read all polylines`);
    assert.match(source, /getState_Layer\(\) === 11/, `${id} has to pick the outline out by its layer`);
  }
});

// This flag decides whether a failed run is reported as having written to the EDA.
test('only preflight checks, the library read and the file export leave the design untouched', () => {
  const readOnly = Object.keys(ACTION_CONTRACTS).filter(id => ACTION_CONTRACTS[id].writesEda === false);
  assert.deepEqual(readOnly, ['doctor', 'queryMode', 'listSessions', 'readLibraryFootprints', 'exportManufacturing', 'reopenReadback']);
});

test('the cleanup actions refuse inputs that do not name a project and the documents of that project', () => {
  const actions = createEdaActions({ sessionId: 'session-1', invoke: () => { throw new Error('no CLI call expected'); } });
  const uuid = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  assert.throws(() => actions.run('wipeProjectDocuments', { projectId: 'p1', schematicUuids: [], pcbUuids: [], boardNames: [] }), /wipeProjectDocuments requires/);
  assert.throws(() => actions.run('wipeProjectDocuments', { projectId: 'p1', schematicUuids: ['s1'], pcbUuids: 'pcb1', boardNames: [] }), /wipeProjectDocuments requires/);
  assert.throws(() => actions.run('wipeProjectDocuments', { projectId: 'p1', schematicUuids: ['s1'] }), /wipeProjectDocuments requires/);
  assert.throws(() => actions.run('deleteProject', { projectUuid: '../something' }), /deleteProject requires a project UUID/);
  assert.throws(() => actions.run('createScratchSchematic', { label: 'design', reuseProjectUuid: 'not-a-uuid' }), /reuseProjectUuid must be a project UUID/);
  assert.throws(() => actions.run('createScratchSchematic', { label: 'bad/label' }), /createScratchSchematic only takes/);
  assert.throws(() => actions.run('resetPcb', { projectId: 'p1', pcbUuid: 'pcb1', boardName: '' }), /resetPcb requires/);
  // A revision may name the netlist the schematic has to read as, or say it trusts what is there; nothing else.
  const placement = { projectId: 'p1', schematicUuid: 's1', schematicName: 'S', pageName: 'P', design: [{ ref: 'R1', part: 'C1', x: 0, y: 0, nets: {} }] };
  for (const converge of [true, {}, { expectBefore: [] }]) assert.throws(() => actions.run('populateSchematic', { ...placement, converge }), /converge must be/);
  assert.throws(() => actions.run('populateSchematic', { ...placement, schematicUuid: undefined, converge: { expectBefore: null } }), /requires project and schematic identity/);
});
