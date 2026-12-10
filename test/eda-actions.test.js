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
  assert.deepEqual(readOnly, ['doctor', 'queryMode', 'listSessions', 'readLibraryFootprints', 'exportManufacturing']);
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
  for (const converge of [true, {}, { expectBefore: [] }]) assert.throws(() => actions.run('populateSchematic', { ...placement, converge }), /converge needs schematicUuid/);
  assert.throws(() => actions.run('populateSchematic', { ...placement, schematicUuid: undefined, converge: { expectBefore: null } }), /converge needs schematicUuid/);
});
