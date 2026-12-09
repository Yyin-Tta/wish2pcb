'use strict';

const CASE_B = {
  schemaVersion: 1,
  description: 'ESP32-C3 最小系统加 I2C 温度传感器',
  power: { inputVoltageV: 5, outputVoltageV: 3.3 },
  functions: [{ type: 'mcu_esp32c3', count: 1 }, { type: 'i2c_temperature_sensor', count: 1 }],
  constraints: { interfaces: ['I2C'], layers: 2, usbProgramming: true },
};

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

function finishFailedDrc(drc, attemptedRepairs = []) {
  const violations = Array.isArray(drc?.violations) ? drc.violations : [];
  if (drc?.status === 'passed' && violations.length === 0) return { status: 'passed', violations: [], attemptedRepairs };
  return { status: 'failed_unresolved', violations, attemptedRepairs, successClaimAllowed: false };
}

module.exports = { CASE_B, compareNetlists, finishFailedDrc };
