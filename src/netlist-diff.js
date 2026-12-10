'use strict';

/**
 * Allow-list comparison of two read-back netlists ({ components: { ref: { pin: net } }, nets: { net: [pin] } }):
 * the revision may only touch the listed components and nets; everything else must stay identical.
 */
function compareNetlists(before, after, allowedRefs, allowedNets = []) {
  const allowed = new Set(allowedRefs);
  const allowedNetSet = new Set(allowedNets);
  const refs = new Set([...Object.keys(before.components ?? {}), ...Object.keys(after.components ?? {})]);
  const changed = [];
  for (const ref of [...refs].sort()) {
    const a = before.components?.[ref] ?? null;
    const b = after.components?.[ref] ?? null;
    if (JSON.stringify(a) !== JSON.stringify(b)) changed.push({ ref, before: a, after: b, allowed: allowed.has(ref) });
  }
  const nets = new Set([...Object.keys(before.nets ?? {}), ...Object.keys(after.nets ?? {})]);
  const changedNets = [...nets].sort().filter(net => JSON.stringify(before.nets?.[net] ?? null) !== JSON.stringify(after.nets?.[net] ?? null));
  const disallowedNets = changedNets.filter(net => !allowedNetSet.has(net));
  return { status: changed.every(item => item.allowed) && disallowedNets.length === 0 ? 'within_scope' : 'constraint_violation', changedComponents: changed, changedNets, disallowedNets };
}

module.exports = { compareNetlists };
