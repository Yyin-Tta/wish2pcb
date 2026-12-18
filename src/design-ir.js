'use strict';

/**
 * The design IR (wish2pcb.design-ir v1) is what a planner, the validators, and the EDA executor share:
 * blocks, rails, nets, components with pin-level connections, and the PCB section (outline, placements,
 * nets to route, optional keepouts and antenna). Nothing here knows a particular circuit.
 */

/** Structural check of an IR: unique names, declared nets, every pin classified once, a consistent PCB section. */
function validateDesignIr(ir) {
  const errors = [];
  if (!ir || typeof ir !== 'object' || ir.schema !== 'wish2pcb.design-ir' || ir.version !== 1) {
    return { status: 'invalid', errors: ['IR schema/version is unsupported.'] };
  }
  if (!Array.isArray(ir.components) || ir.components.length === 0) errors.push('IR components must be a non-empty array.');
  if (!Array.isArray(ir.nets) || ir.nets.length === 0) errors.push('IR nets must be a non-empty array.');
  // A board can have no power rail of its own: a run of an encoder module (an encoder, two resistors and a header,
  // on 2026-12-11) ended here instead of in the EDA.
  if (!Array.isArray(ir.rails)) errors.push('IR rails must be an array.');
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
  if (ir.pcb !== undefined) {
    const { outline, placements, routeNets } = ir.pcb ?? {};
    const bounded = outline && ['left', 'right', 'bottom', 'top'].every(key => Number.isFinite(outline[key]));
    if (!bounded || !(outline.left < outline.right && outline.bottom < outline.top)) errors.push('pcb.outline needs finite bounds with left < right and bottom < top.');
    if (!placements || typeof placements !== 'object' || Array.isArray(placements)) errors.push('pcb.placements must map every component ref to x, y, and rotation.');
    else {
      for (const ref of refs) {
        const placement = placements[ref];
        if (!placement || !['x', 'y', 'rotation'].every(key => Number.isFinite(placement[key]))) errors.push(`pcb.placements.${ref} needs finite x, y, and rotation.`);
        else if (bounded && (placement.x <= outline.left || placement.x >= outline.right || placement.y <= outline.bottom || placement.y >= outline.top)) errors.push(`pcb.placements.${ref} lies outside pcb.outline.`);
      }
      for (const ref of Object.keys(placements)) if (!refs.has(ref)) errors.push(`pcb.placements names unknown component ${ref}.`);
    }
    if (!Array.isArray(routeNets) || routeNets.some(net => !netNames.has(net))) errors.push('pcb.routeNets must list declared nets.');
    else for (const net of routableNets(ir)) if (!routeNets.includes(net)) errors.push(`pcb.routeNets must include ${net}: it joins two or more pins.`);
    const validKeepout = box => box && typeof box.name === 'string' && box.name && ['left', 'right', 'bottom', 'top'].every(key => Number.isFinite(box[key])) &&
      box.left < box.right && box.bottom < box.top && bounded && box.left >= outline.left && box.right <= outline.right && box.bottom >= outline.bottom && box.top <= outline.top;
    if (ir.pcb.keepouts !== undefined && (!Array.isArray(ir.pcb.keepouts) || ir.pcb.keepouts.some(box => !validKeepout(box)))) errors.push('pcb.keepouts must list named bounds inside the outline.');
    // Whether a part is in a keepout is judged by its pads, with the library's geometry, before the design gets here
    // (validateLayout). Judging it here by the anchor disagreed with that for a part whose anchor sits away from its
    // pads: an 18650 holder's anchor lay in the keepout made for the cell's body while its pads did not, the layout
    // passed, and the design was then refused here, on 2026-12-18, with nothing told to the model.
    if (ir.pcb.antenna !== undefined) {
      const { ref, pads, reach, keepout } = ir.pcb.antenna ?? {};
      const module = (Array.isArray(ir.components) ? ir.components : []).find(component => component?.ref === ref);
      const pins = new Set(module?.connections?.flatMap(connection => connection.netlistPins) ?? []);
      if (!module || !Array.isArray(pads) || !pads.length || pads.some(pad => !pins.has(String(pad)))) errors.push('pcb.antenna must name a component and a non-empty list of its pins.');
      if (!(reach?.x > 0 && reach.y > 0) || !(Array.isArray(ir.pcb.keepouts) && ir.pcb.keepouts.some(box => box.name === keepout))) errors.push('pcb.antenna needs a positive reach and the name of a declared keepout.');
      // Pads are attributed to the module by distance, so no other component may sit inside that reach.
      const anchor = placements?.[ref];
      if (anchor && reach?.x > 0 && reach.y > 0) {
        for (const [other, placement] of Object.entries(placements)) {
          if (other !== ref && placement && Math.abs(placement.x - anchor.x) < reach.x && Math.abs(placement.y - anchor.y) < reach.y) errors.push(`pcb.placements.${other} lies inside the antenna reach of ${ref}.`);
        }
      }
    }
  }

  return errors.length ? { status: 'invalid', errors } : { status: 'ready', componentCount: ir.components.length, netCount: netNames.size };
}

/** Nets that join two or more pins, i.e. the ones the PCB stage has to route. */
function routableNets(ir) {
  const pinsByNet = new Map();
  for (const component of ir.components ?? []) {
    for (const connection of component.connections ?? []) {
      if (connection.type !== 'net') continue;
      pinsByNet.set(connection.net, (pinsByNet.get(connection.net) ?? 0) + connection.netlistPins.length);
    }
  }
  return [...pinsByNet].filter(([, pins]) => pins >= 2).map(([net]) => net).sort();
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

module.exports = { compileExpectedNetlist, compilePlacementPlan, routableNets, validateDesignIr };
