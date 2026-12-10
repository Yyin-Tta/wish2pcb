'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createEdaActions } = require('./eda-actions');

/**
 * How to spell a passive so the library search finds the real part. Each series hit the library on
 * 2026-12-10, but not every value resolves to a selectable basic part (1 µF 0603 X7R is an extended part);
 * see docs/eda-notes.md. Every hit is still checked attribute by attribute before it is selected.
 */
const RESISTOR_SERIES = Object.freeze({ '0603': code => `0603WAF${code}T5E` }); // UNI-ROYAL, 1 %, 100 mW
const CAPACITOR_SERIES = Object.freeze({
  '0603|X7R': code => `CC0603KRX7R9BB${code}`, // YAGEO, 50 V
  '0603|X5R': code => `CL10A${code}KB8NNNC`, // Samsung, 50 V
  '0603|X5R 10V': code => `CL10A${code}KP8NNNC`, // Samsung, 10 V: the only basic 10 µF in 0603 the library returned on 2026-12-10
  '0805|X5R': code => `CL21A${code}KAYNNNE`, // Samsung, 25 V
});

/** UNI-ROYAL resistance code: 3-digit mantissa plus the power of ten (10 kΩ -> 1002, 4.7 kΩ -> 4701). */
function resistanceCode(ohms) {
  if (!Number.isInteger(ohms) || ohms < 100) return null;
  const digits = String(ohms);
  const significant = digits.replace(/0+$/, '');
  const exponent = digits.length - significant.length - (3 - significant.length);
  return exponent >= 0 ? significant.padEnd(3, '0') + exponent : null;
}

/** Capacitance code in pF: two mantissa digits plus the power of ten (100 nF -> 104, 10 µF -> 106). */
function capacitanceCode(pF) {
  const digits = String(pF);
  if (!/^\d+$/.test(digits) || digits.length < 3 || !/^\d{1,2}0*$/.test(digits)) return null;
  return digits.replace(/0+$/, '').padEnd(2, '0') + (digits.length - 2);
}

/** Candidate manufacturer part names for one passive spec; empty when no known series covers it. */
function candidateNames(spec) {
  if (spec.kind === 'resistor') {
    const series = RESISTOR_SERIES[spec.package];
    const code = resistanceCode(spec.ohms);
    return series && code ? [series(code)] : [];
  }
  if (spec.kind === 'capacitor') {
    // Without a dielectric, every series known for that package is a candidate.
    const series = Object.keys(CAPACITOR_SERIES).filter(key => key.startsWith(`${spec.package}|`)).map(key => CAPACITOR_SERIES[key]);
    const code = capacitanceCode(spec.pF);
    return code ? series.map(make => make(code)) : [];
  }
  return [];
}

const parseOhms = text => {
  const match = /^([\d.]+)\s*([kKmM]?)Ω$/.exec(String(text ?? '').trim());
  if (!match) return null;
  return Number(match[1]) * { '': 1, k: 1e3, K: 1e3, m: 1e6, M: 1e6 }[match[2]];
};
const parseFarads = text => {
  const match = /^([\d.]+)\s*([munp]?)F$/i.exec(String(text ?? '').trim());
  if (!match) return null;
  return Number(match[1]) * { '': 1, u: 1e-6, U: 1e-6, n: 1e-9, N: 1e-9, p: 1e-12, P: 1e-12 }[match[2]];
};
const parseVolts = text => {
  const match = /^([\d.]+)\s*V$/.exec(String(text ?? '').trim());
  return match ? Number(match[1]) : null;
};
const parsePercent = text => {
  const match = /([\d.]+)\s*%/.exec(String(text ?? ''));
  return match ? Number(match[1]) : null;
};

/** A library name with its LCSC-number suffix removed: real basic parts are named CL21A106KAYNNNE_C15850. */
const baseName = text => String(text ?? '').toUpperCase().replace(/_C\d+$/, '');

/** Why one library candidate does or does not satisfy the spec; an empty list means it does. */
function rejectionReasons(spec, candidate) {
  const attributes = candidate.attributes ?? {};
  const reasons = [];
  if (baseName(candidate.name) !== baseName(candidate.manufacturerPart) || !candidate.manufacturer) reasons.push('不是带厂商信息的真实料号');
  if (spec.kind === 'resistor') {
    const ohms = parseOhms(attributes.Value);
    if (ohms !== spec.ohms) reasons.push(`阻值 ${attributes.Value ?? '未知'} 不等于 ${spec.ohms} Ω`);
    const tolerance = parsePercent(attributes.Tolerance);
    if (tolerance === null || tolerance > (spec.maxTolerancePercent ?? 1)) reasons.push(`精度 ${attributes.Tolerance ?? '未知'} 不满足`);
  } else {
    const farads = parseFarads(attributes.Value);
    if (farads === null || Math.abs(farads - spec.pF * 1e-12) > spec.pF * 1e-12 * 1e-9) reasons.push(`容值 ${attributes.Value ?? '未知'} 不等于规格`);
    const volts = parseVolts(attributes['Voltage Rating']);
    if (volts === null) reasons.push('耐压未知');
    else if (volts < spec.minVoltageV) reasons.push(`耐压 ${attributes['Voltage Rating']} 低于 ${spec.minVoltageV} V`);
    // Without a dielectric of its own a capacitor still has to be a stable X-class MLCC, never Y5V or Z5U.
    const dielectric = String(attributes['Temperature Coefficient'] ?? '').toUpperCase();
    if (!(spec.dielectric ? dielectric.includes(spec.dielectric) : /^X\d[A-Z]$/.test(dielectric))) reasons.push(`介质 ${attributes['Temperature Coefficient'] ?? '未知'} 不是 ${spec.dielectric ?? 'X5R、X7R 一类'}`);
  }
  if (!String(attributes['Supplier Footprint'] ?? '').includes(spec.package)) reasons.push(`封装 ${attributes['Supplier Footprint'] ?? '未知'} 不是 ${spec.package}`);
  if (attributes['JLCPCB Part Class'] !== 'Basic Part') reasons.push(`不是基础库器件（${attributes['JLCPCB Part Class'] ?? '未知'}）`);
  const pins = (candidate.symbolPins ?? []).map(pin => String(pin.pinNumber)).sort();
  const pads = [...new Set((candidate.footprintPads ?? []).map(pad => String(pad.padNumber)))].sort();
  if (JSON.stringify(pins) !== JSON.stringify(['1', '2']) || JSON.stringify(pads) !== JSON.stringify(['1', '2'])) reasons.push('符号引脚或封装焊盘不是两个编号为 1、2 的焊盘');
  return reasons;
}

/** Deterministic choice among what the library returned: first candidate that satisfies every constraint. */
function selectPassives(specs, libraryParts) {
  const byRef = new Map(libraryParts.map(part => [part.ref, part]));
  return specs.map(spec => {
    const candidates = byRef.get(spec.ref)?.candidates ?? [];
    const considered = candidates.map(candidate => ({ supplierPart: candidate.supplierPart, name: candidate.name, reasons: rejectionReasons(spec, candidate) }));
    const winner = candidates.find(candidate => !rejectionReasons(spec, candidate).length);
    return { ...spec, status: winner ? 'selected' : 'no_match', supplierPart: winner?.supplierPart ?? null, name: winner?.name ?? null, considered };
  });
}

/** Bounds that every keepout must satisfy. */
function validBounds(bounds) {
  return bounds && ['left', 'right', 'bottom', 'top'].every(key => Number.isFinite(bounds[key])) && bounds.left < bounds.right && bounds.bottom < bounds.top;
}

const SELECT_PASSIVES = Object.freeze({
  surface: 'editor',
  writesEda: false,
  script: path.join(__dirname, '..', 'scripts', 'eda', 'select-passives.js'),
  timeoutMs: 135000,
  preconditions: [],
  validateInput(input) {
    if (!input || !Array.isArray(input.parts) || !input.parts.length || input.parts.some(part => !/^[A-Z]+\d+$/.test(part.ref ?? '') || !Array.isArray(part.candidates) || !part.candidates.length || part.candidates.some(name => typeof name !== 'string'))) {
      throw new TypeError('selectPassives requires parts with a ref and candidate part names.');
    }
  },
  validateOutput(value, input) {
    if (value?.readOnly !== true || !Array.isArray(value.parts) || value.parts.length !== input.parts.length || value.parts.some((part, index) => part.ref !== input.parts[index].ref || !Array.isArray(part.candidates))) {
      throw new Error('selectPassives did not return library candidates for every part.');
    }
  },
});

/** Read-only: let the Agent pick each passive from the live library. A spec no known series covers, or that nothing satisfies, is no_match. */
function selectPassivesFromLibrary(specs, { sessionId, executable = process.env.LCEDA_PRO_BIN || 'lceda-pro', invoke = spawnSync } = {}) {
  const lookup = specs.filter(spec => candidateNames(spec).length);
  const library = lookup.length
    ? createEdaActions({ sessionId, executable, invoke, contracts: { selectPassives: SELECT_PASSIVES } }).run('selectPassives', { parts: lookup.map(spec => ({ ref: spec.ref, candidates: candidateNames(spec) })) })
    : { parts: [] };
  const selection = selectPassives(specs, library.parts);
  return { status: selection.every(part => part.status === 'selected') ? 'selected' : 'no_match', parts: selection, library };
}

module.exports = { CAPACITOR_SERIES, RESISTOR_SERIES, candidateNames, capacitanceCode, parseFarads, parseOhms, resistanceCode, selectPassives, selectPassivesFromLibrary, validBounds };
