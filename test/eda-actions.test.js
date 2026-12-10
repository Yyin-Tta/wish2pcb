'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ACTION_CONTRACTS } = require('../src/eda-actions');

// A repository-wide move once left every action pointing at the next action's script, so each action is pinned
// to its script together with something only that script reads or calls.
test('every editor action runs the script that handles the arguments the action validates', () => {
  const expected = {
    readLibraryFootprints: ['read-library-geometry.js', 'partNumbers'],
    createScratchSchematic: ['bootstrap-scratch-schematic.js', 'label'],
    populateSchematic: ['populate-schematic.js', 'pageName'],
    verifySchematic: ['verify-schematic.js', 'expectedNetlist'],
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

// This flag decides whether a failed run is reported as having written to the EDA.
test('only preflight checks, the library read and the file export leave the design untouched', () => {
  const readOnly = Object.keys(ACTION_CONTRACTS).filter(id => ACTION_CONTRACTS[id].writesEda === false);
  assert.deepEqual(readOnly, ['doctor', 'queryMode', 'listSessions', 'readLibraryFootprints', 'exportManufacturing']);
});
