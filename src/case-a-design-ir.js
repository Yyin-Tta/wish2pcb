'use strict';

const { matchCaseA, MAX_LED_COUNT } = require('./case-a-template');

// shortcut: the Case C editor scripts pin this branch's schematic and PCB geometry (R4=(800,200), D2=(960,200);
// PCB R4=(810,-730), D2=(920,-730)); pass IR-derived deltas to them once a third branch is needed.
const SECOND_LED_BRANCH = Object.freeze({
  net: 'LED_B',
  resistor: { ref: 'R4', supplierPart: 'C21190', placement: { x: 800, y: 200 } },
  led: { ref: 'D2', supplierPart: 'C2286', placement: { x: 960, y: 200 } },
});

const CASE_A_IR_TEMPLATE = {
  schema: 'wish2pcb.design-ir',
  version: 1,
  designId: 'case-a-usbc-5v-3v3-single-led',
  templateId: 'case-a-usbc-5v-3v3-single-led-schematic-v1',
  blocks: [
    { id: 'usb-c-input', type: 'usb_c_sink', componentRefs: ['J1'], ports: { vbus: 'VBUS', ground: 'GND', cc1: 'CC1', cc2: 'CC2' } },
    { id: '3v3-regulator', type: 'linear_regulator', componentRefs: ['U1'], ports: { input: 'VBUS', output: '+3V3', ground: 'GND' } },
    { id: 'decoupling', type: 'decoupling', componentRefs: ['C1', 'C2'], ports: { inputSide: 'VBUS', outputSide: '+3V3', ground: 'GND' } },
    { id: 'cc-termination', type: 'usb_c_cc_termination', componentRefs: ['R2', 'R3'], ports: { cc1: 'CC1', cc2: 'CC2', ground: 'GND' } },
    { id: 'indicator', type: 'indicator_led', componentRefs: ['R1', 'D1'], ports: { supply: '+3V3', return: 'GND', internal: 'LED_A' } },
  ],
  rails: [
    { name: 'VBUS', kind: 'input_power', nominalVoltageV: 5 },
    { name: '+3V3', kind: 'regulated_power', nominalVoltageV: 3.3 },
    { name: 'GND', kind: 'ground', nominalVoltageV: 0 },
  ],
  nets: [
    { name: 'VBUS', kind: 'power', nominalVoltageV: 5 },
    { name: '+3V3', kind: 'power', nominalVoltageV: 3.3 },
    { name: 'GND', kind: 'ground', nominalVoltageV: 0 },
    { name: 'CC1', kind: 'usb_configuration_channel' },
    { name: 'CC2', kind: 'usb_configuration_channel' },
    { name: 'LED_A', kind: 'indicator_branch' },
  ],
  components: [
    { ref: 'J1', supplierPart: 'C55111723', placement: { x: 160, y: 400 }, connections: [
      { symbolPin: '1', netlistPins: ['1'], type: 'net', net: 'GND' },
      { symbolPin: '2', netlistPins: ['2'], type: 'net', net: 'GND' },
      { symbolPin: '3', netlistPins: ['3'], type: 'net', net: 'GND' },
      { symbolPin: '4', netlistPins: ['4'], type: 'net', net: 'GND' },
      { symbolPin: 'A1', netlistPins: ['A1'], type: 'net', net: 'GND' },
      { symbolPin: 'A4', netlistPins: ['A4'], type: 'net', net: 'VBUS' },
      { symbolPin: 'A5', netlistPins: ['A5'], type: 'net', net: 'CC1' },
      { symbolPin: 'A6', netlistPins: ['A6'], type: 'no_connect' },
      { symbolPin: 'A7', netlistPins: ['A7'], type: 'no_connect' },
      { symbolPin: 'A8', netlistPins: ['A8'], type: 'no_connect' },
      { symbolPin: 'A9', netlistPins: ['A9'], type: 'net', net: 'VBUS' },
      { symbolPin: 'A12', netlistPins: ['A12'], type: 'net', net: 'GND' },
      { symbolPin: 'B1', netlistPins: ['B1'], type: 'net', net: 'GND' },
      { symbolPin: 'B4', netlistPins: ['B4'], type: 'net', net: 'VBUS' },
      { symbolPin: 'B5', netlistPins: ['B5'], type: 'net', net: 'CC2' },
      { symbolPin: 'B6', netlistPins: ['B6'], type: 'no_connect' },
      { symbolPin: 'B7', netlistPins: ['B7'], type: 'no_connect' },
      { symbolPin: 'B8', netlistPins: ['B8'], type: 'no_connect' },
      { symbolPin: 'B9', netlistPins: ['B9'], type: 'net', net: 'VBUS' },
      { symbolPin: 'B12', netlistPins: ['B12'], type: 'net', net: 'GND' },
    ] },
    { ref: 'U1', supplierPart: 'C404027', placement: { x: 450, y: 400 }, connections: [
      { symbolPin: '1', netlistPins: ['1'], type: 'net', net: 'VBUS' },
      { symbolPin: '2', netlistPins: ['2'], type: 'net', net: 'GND' },
      { symbolPin: '3', netlistPins: ['3'], type: 'net', net: 'VBUS' },
      { symbolPin: '4', netlistPins: ['4'], type: 'no_connect' },
      { symbolPin: '5', netlistPins: ['5'], type: 'net', net: '+3V3' },
    ] },
    { ref: 'C1', supplierPart: 'C15850', placement: { x: 300, y: 570 }, connections: [
      { symbolPin: '1', netlistPins: ['1'], type: 'net', net: 'VBUS' },
      { symbolPin: '2', netlistPins: ['2'], type: 'net', net: 'GND' },
    ] },
    { ref: 'C2', supplierPart: 'C15850', placement: { x: 620, y: 570 }, connections: [
      { symbolPin: '1', netlistPins: ['1'], type: 'net', net: '+3V3' },
      { symbolPin: '2', netlistPins: ['2'], type: 'net', net: 'GND' },
    ] },
    { ref: 'R1', supplierPart: 'C21190', placement: { x: 800, y: 400 }, connections: [
      { symbolPin: '1', netlistPins: ['1'], type: 'net', net: '+3V3' },
      { symbolPin: '2', netlistPins: ['2'], type: 'net', net: 'LED_A' },
    ] },
    { ref: 'D1', supplierPart: 'C2286', placement: { x: 960, y: 400 }, connections: [
      { symbolPin: '1', netlistPins: ['1'], type: 'net', net: 'LED_A' },
      { symbolPin: '2', netlistPins: ['2'], type: 'net', net: 'GND' },
    ] },
    { ref: 'R2', supplierPart: 'C25905', placement: { x: 140, y: 190 }, connections: [
      { symbolPin: '1', netlistPins: ['1'], type: 'net', net: 'CC1' },
      { symbolPin: '2', netlistPins: ['2'], type: 'net', net: 'GND' },
    ] },
    { ref: 'R3', supplierPart: 'C25905', placement: { x: 140, y: 80 }, connections: [
      { symbolPin: '1', netlistPins: ['1'], type: 'net', net: 'CC2' },
      { symbolPin: '2', netlistPins: ['2'], type: 'net', net: 'GND' },
    ] },
  ],
  scope: {
    level: 'schematic_only',
    designStatus: 'provisional',
    unresolved: [
      'USB 输入过压与瞬态保护未签核，保护器件尚未放行。',
      '全板电气、热、机械和库存条件未签核。',
      '本 IR 不表示可投板或已完成实板验证。',
    ],
  },
};

function buildCaseAIr(requirements) {
  const match = matchCaseA(requirements, MAX_LED_COUNT);
  if (!match.supported) throw new Error(match.reason);
  const ir = structuredClone(CASE_A_IR_TEMPLATE);
  if (requirements.functions[0].count === 2) {
    const { net, resistor, led } = SECOND_LED_BRANCH;
    ir.designId = 'case-a-usbc-5v-3v3-dual-led';
    ir.nets.push({ name: net, kind: 'indicator_branch' });
    ir.components.push(
      { ref: resistor.ref, supplierPart: resistor.supplierPart, placement: { ...resistor.placement }, connections: [
        { symbolPin: '1', netlistPins: ['1'], type: 'net', net: '+3V3' },
        { symbolPin: '2', netlistPins: ['2'], type: 'net', net },
      ] },
      { ref: led.ref, supplierPart: led.supplierPart, placement: { ...led.placement }, connections: [
        { symbolPin: '1', netlistPins: ['1'], type: 'net', net },
        { symbolPin: '2', netlistPins: ['2'], type: 'net', net: 'GND' },
      ] },
    );
    ir.blocks.find(block => block.type === 'indicator_led').componentRefs.push(resistor.ref, led.ref);
  }
  ir.source = {
    requirementsSchemaVersion: requirements.schemaVersion,
    templateVersion: match.templateId,
    requirements: structuredClone(requirements),
  };
  return ir;
}

/** Case A planner: ask about a missing value, refuse a mismatch, otherwise build the IR. */
function planCaseA(requirements) {
  const match = matchCaseA(requirements);
  if (match.questions) return { status: 'needs_clarification', missing: match.missing, questions: match.questions };
  if (!match.supported) return { status: 'unsupported', reason: match.reason };
  return { status: 'planned', designPlan: buildCaseAIr(requirements) };
}

function validateDesignIr(ir) {
  const errors = [];
  if (!ir || typeof ir !== 'object' || ir.schema !== 'wish2pcb.design-ir' || ir.version !== 1) {
    return { status: 'invalid', errors: ['IR schema/version is unsupported.'] };
  }
  if (!Array.isArray(ir.components) || ir.components.length === 0) errors.push('IR components must be a non-empty array.');
  if (!Array.isArray(ir.nets) || ir.nets.length === 0) errors.push('IR nets must be a non-empty array.');
  if (!Array.isArray(ir.rails) || ir.rails.length === 0) errors.push('IR rails must be a non-empty array.');
  if (!Array.isArray(ir.blocks) || ir.blocks.length === 0) errors.push('IR blocks must be a non-empty array.');
  if (errors.length) return { status: 'invalid', errors };

  const refs = new Set();
  const netNames = new Set();
  for (const net of ir.nets) {
    if (!net || typeof net.name !== 'string' || !net.name.trim()) errors.push('Each net needs a non-empty name.');
    else if (netNames.has(net.name)) errors.push(`Duplicate net name: ${net.name}.`);
    else netNames.add(net.name);
    if (typeof net?.kind !== 'string' || !net.kind) errors.push(`${net?.name ?? '?'} needs a net kind.`);
    if (Object.hasOwn(net ?? {}, 'nominalVoltageV') && !Number.isFinite(net.nominalVoltageV)) errors.push(`${net?.name ?? '?'} has an invalid nominal voltage.`);
  }

  for (const component of ir.components) {
    if (!component || typeof component.ref !== 'string' || !component.ref.trim()) errors.push('Each component needs a ref.');
    else if (refs.has(component.ref)) errors.push(`Duplicate component ref: ${component.ref}.`);
    else refs.add(component.ref);
    if (typeof component?.supplierPart !== 'string' || !component.supplierPart) errors.push(`${component?.ref ?? '?'} needs a supplierPart.`);
    if (!Number.isFinite(component?.placement?.x) || !Number.isFinite(component?.placement?.y)) errors.push(`${component?.ref ?? '?'} needs finite placement coordinates.`);
    if (!Array.isArray(component?.connections) || component.connections.length === 0) {
      errors.push(`${component?.ref ?? '?'} needs pin connections.`);
      continue;
    }
    const symbolPins = new Set();
    const netlistPins = new Set();
    for (const connection of component.connections) {
      if (typeof connection.symbolPin !== 'string' || !connection.symbolPin) errors.push(`${component.ref} has a connection without symbolPin.`);
      else if (symbolPins.has(connection.symbolPin)) errors.push(`${component.ref} duplicates symbol pin ${connection.symbolPin}.`);
      else symbolPins.add(connection.symbolPin);
      if (!['net', 'no_connect'].includes(connection.type)) errors.push(`${component.ref}.${connection.symbolPin ?? '?'} has an invalid connection type.`);
      if (connection.type === 'net' && !netNames.has(connection.net)) errors.push(`${component.ref}.${connection.symbolPin} references undeclared net ${connection.net}.`);
      if (connection.type === 'no_connect' && Object.hasOwn(connection, 'net')) errors.push(`${component.ref}.${connection.symbolPin} NC must not name a net.`);
      if (!Array.isArray(connection.netlistPins) || connection.netlistPins.length === 0) errors.push(`${component.ref}.${connection.symbolPin ?? '?'} needs netlistPins for readback.`);
      for (const pin of connection.netlistPins ?? []) {
        if (typeof pin !== 'string' || !pin) errors.push(`${component.ref} has an invalid netlist pin alias.`);
        else if (netlistPins.has(pin)) errors.push(`${component.ref} duplicates netlist pin alias ${pin}.`);
        else netlistPins.add(pin);
      }
    }
  }

  const railNames = new Set();
  for (const rail of ir.rails) {
    if (!rail || typeof rail.name !== 'string' || !rail.name.trim()) errors.push('Each rail needs a non-empty name.');
    else if (railNames.has(rail.name)) errors.push(`Duplicate rail name: ${rail.name}.`);
    else railNames.add(rail.name);
    if (typeof rail?.kind !== 'string' || !rail.kind) errors.push(`${rail?.name ?? '?'} needs a rail kind.`);
    if (!Number.isFinite(rail?.nominalVoltageV)) errors.push(`${rail?.name ?? '?'} needs a finite nominal voltage.`);
    if (typeof rail?.name === 'string' && !netNames.has(rail.name)) errors.push(`Rail ${rail.name} has no matching net.`);
  }

  const blockIds = new Set();
  const blockComponents = new Set();
  for (const block of ir.blocks) {
    if (!block || typeof block.id !== 'string' || !block.id.trim()) errors.push('Each block needs a non-empty id.');
    else if (blockIds.has(block.id)) errors.push(`Duplicate block id: ${block.id}.`);
    else blockIds.add(block.id);
    if (typeof block?.type !== 'string' || !block.type) errors.push(`${block?.id ?? '?'} needs a block type.`);
    if (!Array.isArray(block?.componentRefs) || block.componentRefs.length === 0) {
      errors.push(`${block?.id ?? '?'} needs componentRefs.`);
    } else {
      for (const ref of block.componentRefs) {
        if (!refs.has(ref)) errors.push(`${block.id} references unknown component ${ref}.`);
        if (blockComponents.has(ref)) errors.push(`Component ${ref} belongs to multiple blocks.`);
        blockComponents.add(ref);
      }
    }
    if (!block?.ports || typeof block.ports !== 'object' || Array.isArray(block.ports)) {
      errors.push(`${block?.id ?? '?'} needs a ports object.`);
    } else {
      for (const [port, net] of Object.entries(block.ports)) {
        if (!port || typeof net !== 'string' || !netNames.has(net)) errors.push(`${block.id}.${port} references undeclared net ${net}.`);
      }
    }
  }
  for (const ref of refs) if (!blockComponents.has(ref)) errors.push(`Component ${ref} is not assigned to a block.`);

  return errors.length ? { status: 'invalid', errors } : { status: 'ready', componentCount: ir.components.length, netCount: netNames.size };
}

function compilePlacementPlan(ir) {
  const validation = validateDesignIr(ir);
  if (validation.status !== 'ready') throw new Error(`Cannot compile invalid design IR: ${validation.errors.join(' ')}`);
  return ir.components.map(component => ({
    ref: component.ref,
    part: component.supplierPart,
    x: component.placement.x,
    y: component.placement.y,
    nets: Object.fromEntries(component.connections.flatMap(connection => connection.netlistPins.map(pin => [
      pin,
      connection.type === 'no_connect' ? null : connection.net,
    ]))),
  }));
}

function compileExpectedNetlist(ir) {
  const validation = validateDesignIr(ir);
  if (validation.status !== 'ready') throw new Error(`Cannot compile invalid design IR: ${validation.errors.join(' ')}`);
  return Object.fromEntries(ir.components.map(component => [
    component.ref,
    Object.fromEntries(component.connections.flatMap(connection => connection.netlistPins.map(pin => [
      pin,
      connection.type === 'no_connect' ? '' : connection.net,
    ]))),
  ]));
}

module.exports = { SECOND_LED_BRANCH, buildCaseAIr, compileExpectedNetlist, compilePlacementPlan, planCaseA, validateDesignIr };
