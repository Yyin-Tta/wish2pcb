'use strict';

const { createEdaActions } = require('./eda-actions');
const { SELECT_PASSIVES } = require('./passive-selection');

/**
 * A pin header written to its size is chosen from the library the way a resistor is, not learned from a datasheet.
 * The library names these parts by series and spells the size into the name: XKB's PZ254V-11-06P is a 2.54 mm
 * single-row pin header of six positions, straight, through-hole, and every size from one to forty positions answered
 * to that pattern on 2026-12-18, with its pitch, rows and pin count among its attributes.
 *
 * Why this is by spec: asked for "a 2.54 mm 6-pin header" in the open-source batches, the search terms the model
 * wrote turned up the user-contributed entries the library lists first, none with a datasheet; the one real part that
 * came back could not be learned from its symbol, whose pins carry numbers and no names. Two wishes that wanted a
 * 6-pin header got a 5-pin one and a 5-pin one next to a 4-pin one, and five exported boards stood five or six 2-pin
 * sockets in for one header (that last was the requirement's count, fixed on its own).
 */
const HEADER_SERIES = pins => `PZ254V-11-${String(pins).padStart(2, '0')}P`;
const HEADER_POSITIONS = Object.freeze({ min: 1, max: 40 });
const HEADER_PITCH = 2.54;
// What the library held of the series when every size was asked for on 2026-12-18 (21, 23 and 27 to 39 answered
// nothing, by name and by keyword alike). The library is asked all the same: this is said to the model, not trusted.
const HEADER_SIZES_TEXT = '1 到 20 针和 22、24、25、26、30、40 针';

/** A pin header as the model wrote it: "1x6P", "6P", "6针", with the pitch in the package ("2.54mm"). */
function headerSpec(part, ref, errors) {
  const value = String(part.value ?? '').trim();
  const match = /^(?:(\d+)\s*[xX*×]\s*)?(\d{1,2})\s*(?:P|针|pin|pins)?$/i.exec(value);
  if (!match) {
    errors.push(`${ref}: 无法识别的排针规格 ${value || '（空）'}；请写成 1x6P、8P 这样的形式（针数 1 到 ${HEADER_POSITIONS.max}）。`);
    return null;
  }
  const rows = Number(match[1] ?? 1);
  const pins = Number(match[2]);
  // Two rows number their pins by a convention of their own, which the model would have to be told; a double-row header is left to the learning flow.
  if (rows !== 1) {
    errors.push(`${ref}: Agent 只按规格选单排排针（如 1x6P）；双排排针请写成 need，说明针数和间距，Agent 会到器件库里找。`);
    return null;
  }
  if (pins < HEADER_POSITIONS.min || pins > HEADER_POSITIONS.max) {
    errors.push(`${ref}: 排针的针数要在 ${HEADER_POSITIONS.min} 到 ${HEADER_POSITIONS.max} 之间，现在是 ${pins}；针数更多时用两个排针，或写成 need。`);
    return null;
  }
  const packageText = String(part.package ?? '').trim();
  const pitch = packageText ? Number(/^([\d.]+)\s*(?:mm)?$/i.exec(packageText)?.[1] ?? NaN) : HEADER_PITCH;
  if (!(Math.abs(pitch - HEADER_PITCH) <= 1e-6)) {
    errors.push(`${ref}: Agent 只按规格选 ${HEADER_PITCH} mm 间距的排针，package 请填 2.54mm 或留空；别的间距请写成 need。`);
    return null;
  }
  return { kind: 'pin_header', pins, pitch: HEADER_PITCH };
}

const describeHeader = spec => `${spec.pitch} mm 单排直插排针 1×${spec.pins}P`;

/** What to tell the model when the library gave nothing for a pin header. */
function headerAdvice(spec) {
  return `器件库里没有找到 ${describeHeader(spec)}（基础库和扩展库都找了）。这个系列在库里实测有 ${HEADER_SIZES_TEXT}，请换成其中的一种，针数不够时用两个排针并排；也可以写成 need，让 Agent 到器件库里找别的排针。`;
}

const millimetres = text => Number(/^([\d.]+)\s*mm$/i.exec(String(text ?? '').trim())?.[1] ?? NaN);
const pinsOf = text => Number(/^(\d+)\s*P?$/i.exec(String(text ?? '').trim())?.[1] ?? NaN);
const numbers = items => JSON.stringify([...new Set((items ?? []).map(item => String(item.pinNumber ?? item.padNumber)))].sort((one, other) => Number(one) - Number(other)));
const expectedNumbers = count => JSON.stringify(Array.from({ length: count }, (_value, index) => String(index + 1)));

/** Why one library candidate does or does not satisfy the spec; an empty list means it does. */
function rejectionReasons(spec, candidate) {
  const attributes = candidate.attributes ?? {};
  const reasons = [];
  if (!candidate.manufacturer || !candidate.manufacturerPart) reasons.push('不是带厂商信息的真实料号');
  const pitch = millimetres(attributes.Pitch);
  if (pitch !== spec.pitch) reasons.push(`间距 ${attributes.Pitch ?? '未知'} 不是 ${spec.pitch} mm`);
  if (!/^单排|1\s*row/i.test(String(attributes['Number of Rows'] ?? ''))) reasons.push(`不是单排（${attributes['Number of Rows'] ?? '未知'}）`);
  const pins = pinsOf(attributes['Number of Pins']);
  if (pins !== spec.pins) reasons.push(`针数 ${attributes['Number of Pins'] ?? '未知'} 不是 ${spec.pins}`);
  // A right-angle header has the same pins and another footprint: only the straight one is chosen blindly.
  if (attributes['Mounting Type'] && !/直插|through/i.test(attributes['Mounting Type'])) reasons.push(`不是直插（${attributes['Mounting Type']}）`);
  if (numbers(candidate.symbolPins) !== expectedNumbers(spec.pins) || numbers(candidate.footprintPads) !== expectedNumbers(spec.pins)) reasons.push(`符号引脚或封装焊盘不是 1 到 ${spec.pins} 的编号`);
  return reasons;
}

const isBasic = candidate => candidate.attributes?.['JLCPCB Part Class'] === 'Basic Part';
// The plain series part goes before its coloured and height-coded variants.
const isPlain = (spec, candidate) => String(candidate.manufacturerPart ?? '').toUpperCase() === HEADER_SERIES(spec.pins);

/**
 * Deterministic choice among what the library returned: the plain series part that satisfies every constraint, else a
 * basic part that does, else any that does. A basic part is stocked and carries no loading fee, which is why it comes
 * before the rest; it is not a condition, because the requirement comes first (the user, 2026-12-11).
 */
function selectHeaders(specs, libraryParts) {
  const byRef = new Map(libraryParts.map(part => [part.ref, part]));
  return specs.map(spec => {
    const candidates = byRef.get(spec.ref)?.candidates ?? [];
    const considered = candidates.map(candidate => ({ supplierPart: candidate.supplierPart, name: candidate.name, reasons: rejectionReasons(spec, candidate) }));
    const acceptable = candidates.filter(candidate => !rejectionReasons(spec, candidate).length);
    const winner = acceptable.find(candidate => isPlain(spec, candidate)) ?? acceptable.find(isBasic) ?? acceptable[0] ?? null;
    return { ...spec, status: winner ? 'selected' : 'no_match', supplierPart: winner?.supplierPart ?? null, name: winner?.manufacturerPart ?? winner?.name ?? null, partClass: !winner ? null : isBasic(winner) ? 'basic' : 'extended', currentRating: winner?.attributes?.['Current Rating'] ?? null, pinStructure: winner?.attributes?.['Pin Structure'] ?? null, considered };
  });
}

/**
 * Read-only: let the Agent pick each pin header from the live library by the name its series spells for that size.
 * A size nothing in the library satisfies is no_match.
 */
function selectHeadersFromLibrary(specs, { sessionId, executable = process.env.LCEDA_PRO_BIN || 'lceda-pro', invoke = require('node:child_process').spawnSync } = {}) {
  if (!specs.length) return { status: 'selected', parts: [] };
  if (specs.some(spec => !/^[A-Z]+\d+$/.test(spec.ref ?? ''))) throw new TypeError('selectHeaders requires a ref for every pin header, as J1.');
  const ask = list => createEdaActions({ sessionId, executable, invoke, contracts: { selectPassives: SELECT_PASSIVES } }).run('selectPassives', { parts: list.map(spec => ({ ref: spec.ref, candidates: [HEADER_SERIES(spec.pins)] })) }).parts;
  let library = ask(specs);
  // The library answers a search of several names unreliably: asked eleven sizes at once on 2026-12-18, it dropped the
  // eighth and the eleventh, and asked thirteen at once it dropped the fifth; each answered at once when asked alone.
  // So a size that came back with nothing is asked for on its own once more before it is called absent; a call
  // that comes back empty is itself asked three times inside the script.
  for (const spec of specs) {
    if (!library.find(part => part.ref === spec.ref)?.candidates.length) library = [...library.filter(part => part.ref !== spec.ref), ...ask([spec])];
  }
  const selection = selectHeaders(specs, library);
  return { status: selection.every(part => part.status === 'selected') ? 'selected' : 'no_match', parts: selection, library };
}

/**
 * What the Agent knows about a pin header it chose: a connector with numbered pins. Nothing is claimed about it
 * beyond what the library said of it, so it goes among the devices nobody has reviewed.
 */
function headerEntry(chosen) {
  const pins = Array.from({ length: chosen.pins }, (_value, index) => ({ number: String(index + 1), name: String(index + 1), kind: 'io' }));
  return {
    supplierPart: chosen.supplierPart,
    name: chosen.name,
    // "排针" is in it so that a requirement asking for 排针 recognises the part: the library names it by its number.
    description: `2.54 mm 单排直插排针 1×${chosen.pins}P（${chosen.pinStructure ?? `${chosen.pins} 针`}；按规格从器件库选的，引脚只有编号）`,
    category: 'connector',
    supplyV: null,
    pins,
    facts: chosen.currentRating ? [{ topic: '额定电流', value: String(chosen.currentRating) }] : [],
    outputCurrentMA: null,
    outputCurrentTopic: null,
    bySpec: true,
  };
}

// A need that describes a plain 2.54 mm single-row pin header is better written to its size: the model writes the need
// the way it would say it ("2.54 mm 间距 6 针直插排针").
const NOT_PLAIN = /排母|母座| female|双排|2\s*[xX*×]\s*\d|弯|侧|卧|贴片|SMD|1\.27|1\.0|2\.0|5\.08|3\.96|\bXH\b|\bPH\b|\bJST\b|端子|座/i;
const plainHeaderNeed = need => /排针|pin\s*header/i.test(need) && !NOT_PLAIN.test(need);
const HEADER_INSTEAD = ref => `${ref}: 2.54 mm 的单排直插排针请按规格写：kind 填 pin_header、value 填 1x6P 这样的规格、package 填 2.54mm，引脚编号是 1 到针数，Agent 会到器件库里按规格选；不要写成 need。`;

module.exports = { HEADER_INSTEAD, HEADER_PITCH, HEADER_POSITIONS, HEADER_SERIES, describeHeader, headerAdvice, headerEntry, headerSpec, plainHeaderNeed, selectHeaders, selectHeadersFromLibrary };
