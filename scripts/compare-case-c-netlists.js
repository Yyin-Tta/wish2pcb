'use strict';
const fs = require('node:fs');
function readJson(path) { try { return JSON.parse(fs.readFileSync(path, 'utf8')); } catch (error) { throw new Error('Cannot read JSON ' + path + ': ' + error.message); } }
function stable(value) { if (Array.isArray(value)) return value.map(stable); if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])); return value; }
function main() {
  const baselinePath = process.argv[2] || 'docs/evidence/case-a-baseline-netlist-2026-12-09.json';
  const currentPath = process.argv[3] || 'docs/evidence/case-c-incremental-led-2026-12-09.json';
  const baseline = readJson(baselinePath), evidence = readJson(currentPath), current = evidence.current;
  if (!baseline.projectId || baseline.projectId !== evidence.project.uuid) throw new Error('project identity mismatch');
  const before = { components: baseline.components, nets: baseline.nets }, after = { components: current.components, nets: current.nets };
  const allowedRefs = new Set(['R4', 'D2']), allowedNets = new Set(['GND', '+3V3', 'LED_B']), protectedNets = ['VBUS', 'CC1', 'CC2', 'LED_A'];
  const refs = [...new Set([...Object.keys(before.components), ...Object.keys(after.components)])].sort();
  const changedComponents = refs.filter(ref => JSON.stringify(stable(before.components[ref] ?? null)) !== JSON.stringify(stable(after.components[ref] ?? null))).map(ref => ({ ref, before: before.components[ref] ?? null, after: after.components[ref] ?? null, allowed: allowedRefs.has(ref) }));
  const netNames = [...new Set([...Object.keys(before.nets), ...Object.keys(after.nets)])].sort();
  const changedNets = netNames.filter(net => JSON.stringify(stable(before.nets[net] ?? null)) !== JSON.stringify(stable(after.nets[net] ?? null)));
  const protectedComponentChanges = Object.keys(before.components).filter(ref => JSON.stringify(stable(before.components[ref])) !== JSON.stringify(stable(after.components[ref] ?? null)));
  const protectedNetChanges = protectedNets.filter(net => JSON.stringify(stable(before.nets[net] ?? null)) !== JSON.stringify(stable(after.nets[net] ?? null)));
  const withinScope = changedComponents.every(item => item.allowed) && changedNets.every(net => allowedNets.has(net)) && protectedComponentChanges.length === 0 && protectedNetChanges.length === 0 && Boolean(after.components.R4 && after.components.D2);
  const result = { status: withinScope ? 'within_scope' : 'constraint_violation', projectId: baseline.projectId, changedComponents, changedNets, allowedChangedNets: [...allowedNets], protectedComponentChanges, protectedNetChanges };
  process.stdout.write(JSON.stringify(result, null, 2) + '\n'); if (!withinScope) process.exitCode = 1;
}
try { main(); } catch (error) { process.stderr.write(JSON.stringify({ status: 'error', error: error.message }) + '\n'); process.exitCode = 2; }
