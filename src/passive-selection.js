'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createEdaActions } = require('./eda-actions');

/**
 * How to spell a passive so the library search finds the real part. Each series hit the library on
 * 2026-12-10 and 2026-12-11, but not every value resolves to a selectable basic part (1 µF 0603 X7R is an extended
 * part); see docs/eda-notes.md. Every hit is still checked attribute by attribute before it is selected.
 */
const RESISTOR_SERIES = Object.freeze({
  '0402': code => `0402WGF${code}TCE`, // UNI-ROYAL, 1 %, 62.5 mW
  '0603': code => `0603WAF${code}T5E`, // UNI-ROYAL, 1 %, 100 mW
  // The reference boards of the open-source set use 0805 and 1206 resistors in 13 and 3 projects, below 100 Ω in 5
  // (current-sense and jumper resistors): asked on 2026-12-11, these are how the library spells them.
  '0805': code => `0805W8F${code}T5E`, // UNI-ROYAL, 1 %, 125 mW
  '1206': code => `1206W4F${code}T5E`, // UNI-ROYAL, 1 %, 250 mW
});
const CAPACITOR_SERIES = Object.freeze({
  '0402|X7R': code => `CC0402KRX7R9BB${code}`, // YAGEO, 50 V
  '0402|X7R Fenghua': code => `0402B${code}K500NT`, // Fenghua, 50 V
  '0402|X7R 16V': code => `CL05B${code}KO5NNNC`, // Samsung, 16 V
  '0402|X5R 16V': code => `CL05A${code}KO5NNNC`, // Samsung, 16 V
  '0603|X7R': code => `CC0603KRX7R9BB${code}`, // YAGEO, 50 V
  '0603|X5R': code => `CL10A${code}KB8NNNC`, // Samsung, 50 V
  '0603|X5R 10V': code => `CL10A${code}KP8NNNC`, // Samsung, 10 V: the only basic 10 µF in 0603 the library returned on 2026-12-10
  '0805|X5R': code => `CL21A${code}KAYNNNE`, // Samsung, 25 V
  // Added on 2026-12-11: 1 nF, 10 nF, 22 nF, 47 nF, 2.2 µF and 4.7 µF in 0603 are basic parts only in these.
  '0603|C0G': code => `CL10C${code}JB8NNNC`, // Samsung, 50 V
  '0603|X7R Samsung': code => `CL10B${code}KB8NNNC`, // Samsung, 50 V
  '0603|X7R Fenghua': code => `0603B${code}K500NT`, // Fenghua, 50 V
  '0603|X5R 16V': code => `CL10A${code}KO8NNNC`, // Samsung, 16 V
  '0805|X7R': code => `CC0805KRX7R9BB${code}`, // YAGEO, 50 V
  '0805|X7R Fenghua': code => `0805B${code}K500NT`, // Fenghua, 50 V
  // Fenghua spells the voltage into the name (101 is 100 V, 250 is 25 V, 500 is 50 V), which is how 100 V is asked
  // for by name.
  '0603|X7R Fenghua 100V': code => `0603B${code}K101NT`, // Fenghua, 100 V
  '0805|X7R Fenghua 100V': code => `0805B${code}K101NT`, // Fenghua, 100 V
  '1206|X7R Fenghua': code => `1206B${code}K500NT`, // Fenghua, 50 V
  '1206|X7R Fenghua 25V': code => `1206B${code}K250NT`, // Fenghua, 25 V
  '1206|X7R Fenghua 100V': code => `1206B${code}K101NT`, // Fenghua, 100 V
});

/**
 * What the live library held as basic parts when it was asked name by name on 2026-12-11 (ten names a time; asked
 * forty-five at a time it drops answers). A model that guesses a value outside this loses a design round each time,
 * so it is told these and sent towards the nearest of them. A basic part is preferred, not required: on 2026-12-11
 * the user set the order of priorities, the requirement first and the loading fee and stock of extended parts last.
 */
const BASIC_RESISTORS = Object.freeze([100, 120, 150, 200, 220, 270, 300, 330, 390, 470, 510, 560, 680, 820,
  1000, 1200, 1500, 1800, 2000, 2200, 2400, 2700, 3000, 3300, 3600, 3900, 4700, 5100, 5600, 6200, 6800, 7500, 8200, 9100,
  10000, 12000, 13000, 15000, 18000, 20000, 22000, 24000, 27000, 30000, 33000, 39000, 47000, 51000, 56000, 68000, 75000, 82000,
  100000, 120000, 150000, 200000, 220000, 300000, 330000, 470000, 510000, 1000000, 2000000]);
const BASIC_CAPACITORS = Object.freeze([
  // A crystal's load capacitors: asked for by name on 2026-12-13 (C1653 and C38523).
  { package: '0603', pF: 12, volts: 50 }, { package: '0603', pF: 22, volts: 50 },
  { package: '0603', pF: 100, volts: 50 }, { package: '0603', pF: 1000, volts: 50 }, { package: '0603', pF: 2200, volts: 50 }, { package: '0603', pF: 4700, volts: 50 },
  { package: '0603', pF: 10000, volts: 50 }, { package: '0603', pF: 22000, volts: 50 }, { package: '0603', pF: 47000, volts: 50 }, { package: '0603', pF: 100000, volts: 50 },
  { package: '0603', pF: 1e6, volts: 50 }, { package: '0603', pF: 2.2e6, volts: 16 }, { package: '0603', pF: 4.7e6, volts: 16 }, { package: '0603', pF: 10e6, volts: 10 },
  { package: '0805', pF: 4700, volts: 50 }, { package: '0805', pF: 100000, volts: 50 }, { package: '0805', pF: 10e6, volts: 25 },
]);
// The highest voltage the series known for a package are rated for, and so the highest a name can be spelled for.
const SERIES_TOP_VOLTAGE = Object.freeze({ '0402': 50, '0603': 100, '0805': 100, '1206': 100 });
// Capacitors outside those series are found through the extended-library family whose name spells everything out,
// CC<package><dielectric><volts>V<code>: asked for "CC0805X7R100V104" on 2026-12-11, the library returned the 100 nF
// 100 V 0805 X7R parts of that family and nothing else. A search by value and voltage ("100nF 100V 0805") does not
// work: it comes back with user-contributed entries that carry no attributes. The classes the family comes in.
const FAMILY_VOLTAGES = Object.freeze([10, 16, 25, 50, 100]);

// An aluminium electrolytic capacitor, SMD. The library finds them by series: Lelon's VEJ spells capacitance, then
// tolerance, then voltage (VEJ471M1E… is 470 µF, ±20 %, 25 V) and Panasonic's FK the other way round (EEEFK1E471…).
// Asked for the value and the voltage ("470uF 25V") it returns user-contributed entries and parts that merely contain
// the numbers (asked on 2026-12-12). The letters are rated voltages; what comes back is still held to its own attributes.
const POLARISED_SERIES = Object.freeze({ VEJ: (code, volts) => `VEJ${code}M${volts}`, EEEFK: (code, volts) => `EEEFK${volts}${code}` });
const RATED_VOLTAGE_CODE = Object.freeze({ '0G': 4, '0J': 6.3, '1A': 10, '1C': 16, '1D': 20, '1E': 25, '1V': 35, '1H': 50, '1K': 80, '2A': 100 });
// How the model names one: the package says the kind, and the Agent finds the size.
const ELECTROLYTIC = /^electrolytic|电解|alumi?n?ium/i;

const ohmsText = ohms => (ohms >= 1e6 ? `${Number((ohms / 1e6).toFixed(2))} MΩ` : ohms >= 1e3 ? `${Number((ohms / 1e3).toFixed(2))} kΩ` : `${ohms} Ω`);
const faradsText = pF => (pF >= 1e6 ? `${Number((pF / 1e6).toFixed(2))} µF` : pF >= 1e3 ? `${Number((pF / 1e3).toFixed(2))} nF` : `${pF} pF`);

/** The values closest to a spec, one below and one above it, among those the basic library is known to hold. */
function nearestAvailable(spec) {
  const value = spec.kind === 'resistor' ? spec.ohms : spec.pF;
  const candidates = spec.kind === 'resistor'
    ? BASIC_RESISTORS
    : BASIC_CAPACITORS.filter(part => part.package === spec.package && part.volts >= (spec.minVoltageV ?? 0)).map(part => part.pF);
  const below = candidates.filter(item => item < value).at(-1);
  const above = candidates.find(item => item > value);
  return [below, above].filter(item => item !== undefined).map(spec.kind === 'resistor' ? ohmsText : faradsText);
}

/** Whether a capacitor can be asked for by a manufacturer part name: a series is known for its package, at a voltage that series is rated for. */
const coveredBySeries = spec => candidateNames(spec).length > 0 && (spec.minVoltageV ?? 0) <= (SERIES_TOP_VOLTAGE[spec.package] ?? 0);

/**
 * Searches for a capacitor the series known do not cover, or that they gave nothing for: the family's name up to the
 * value, in every voltage class from the one that takes the voltage asked for up to 50 V, or in 100 V above that.
 */
function familyQueries(spec) {
  if (spec.kind !== 'capacitor') return [];
  const code = capacitanceCode(spec.pF);
  if (!code) return [];
  if (spec.polarised) {
    // The code the series use counts in microfarads (471 is 470 µF); below 10 µF it cannot be spelled.
    const [mantissa, exponent] = [code.slice(0, 2), Number(code[2])];
    if (exponent < 6) return [];
    const microfarads = `${mantissa}${exponent - 6}`;
    const need = spec.minVoltageV ?? 0;
    return Object.entries(RATED_VOLTAGE_CODE).filter(([, volts]) => volts >= need).flatMap(([letters]) => Object.values(POLARISED_SERIES).map(make => make(microfarads, letters)));
  }
  // Every class up to 50 V, because a value sits in any of them: a real run was told 22 µF in 0805 was not to be
  // had, and it sits in the 25 V class, which asking only for the lowest two classes skipped.
  const need = spec.minVoltageV ?? 0;
  const classes = FAMILY_VOLTAGES.filter(volts => volts >= need && (volts <= 50 || need > 50));
  const dielectrics = spec.dielectric ? [spec.dielectric] : ['X7R', 'X5R'];
  return (classes.length ? classes : [FAMILY_VOLTAGES.at(-1)]).flatMap(volts => dielectrics.map(dielectric => `CC${spec.package}${dielectric}${volts}V${code}`));
}

/** What to tell the model when the library gave nothing for a passive: why, and where to go instead. */
function unavailableAdvice(spec) {
  const wanted = spec.kind === 'resistor' ? ohmsText(spec.ohms) : faradsText(spec.pF);
  const voltage = spec.minVoltageV ?? 0;
  const near = nearestAvailable(spec);
  if (spec.kind === 'resistor') {
    if (!RESISTOR_SERIES[spec.package]) return `Agent 只会在 ${Object.keys(RESISTOR_SERIES).sort().join('、')} 里选电阻，请改成这几种封装。`;
    // A value the library is known to hold that it did not return is not reported as absent from the library.
    return BASIC_RESISTORS.includes(spec.ohms)
      ? `器件库这次没有返回 ${wanted} 的基础库电阻（按 2026-12-11 的记录它应该在），可能是库搜索出了问题；最接近的其他可用值是 ${near.join(' 和 ')}。`
      : `器件库里没有找到 ${wanted} 的 ${spec.package} 电阻${near.length ? `；最接近的基础库阻值是 ${near.join(' 和 ')}` : ''}。请换一个阻值或封装，电阻的功率 Agent 没有核对。`;
  }
  if (spec.polarised) {
    // The series count in microfarads; a value they cannot spell is not in the library at all.
    if (!familyQueries({ ...spec, minVoltageV: 0 }).length) return `贴片铝电解电容请写 10 µF 到 1000 µF 之间的常见容值（10、22、47、100、220、470、1000 µF），库里没有 ${wanted} 这样的规格；更小的容值用陶瓷电容。`;
    return `器件库里没有找到 ${wanted}、耐压不低于 ${voltage} V 的贴片铝电解电容。请换一个常见的容值（10、22、47、100、220、470、1000 µF），或者用几只耐压够的陶瓷电容并联。${voltage > 0 ? '这个电压是你自己定的就降低它；是用户说的就不能降，请在 questions 里告诉用户，请用户降低这个电压。' : ''}`;
  }
  const held = BASIC_CAPACITORS.filter(part => part.package === spec.package && part.pF === spec.pF);
  const list = parts => parts.map(part => `${faradsText(part.pF)}（${part.volts} V）`).join('、');
  // What the basic library holds at this value says which dead end it is: a value it has but did not return, one it
  // has only below the voltage asked for, or one it does not have at all.
  const note = held.some(part => part.volts >= voltage) ? `基础库里按记录有 ${list(held.filter(part => part.volts >= voltage))}，这次器件库没有返回，可能是库搜索出了问题；`
    : held.length ? `基础库里有 ${list(held)}，耐压不到它所接网络要求的 ${voltage} V；扩展库里也没有找到耐压够的。` : '';
  // The voltage is the user's to lower when the user named it. Two real runs offered the user relaxations the Agent
  // cannot honour, the margin being fixed, and went round three times.
  const user = voltage > 0 ? '这个电压是你自己定的就降低它；是用户说的就不能降，请在 questions 里告诉用户，请用户降低这个电压。' : '';
  return `器件库里没有找到 ${wanted}${voltage > 0 ? `、耐压不低于 ${voltage} V` : ''} 的 ${spec.package} 电容（基础库和扩展库都找了）。${note}请换一个容值或封装，或者用几只耐压够的小容值并联。${near.length ? `最接近的基础库容值是 ${near.join(' 和 ')}。` : ''}${user}`;
}

/** What the family held on 2026-12-11, the largest value in each package and voltage class, for the model to aim at. */
const FAMILY_RANGE = Object.freeze({ '0805': Object.freeze({ 25: '22 µF', 50: '4.7 µF', 100: '1 µF' }), '1206': Object.freeze({ 50: '10 µF', 100: '680 nF' }), '1210': Object.freeze({ 25: '47 µF', 50: '10 µF', 100: '2.2 µF' }) });
const describeFamily = () => Object.entries(FAMILY_RANGE).map(([pkg, classes]) => `${pkg}：${Object.entries(classes).map(([volts, value]) => `${volts} V 到 ${value}`).join('、')}`).join('；');

/** The values the basic library is known to hold, for the model to choose from. */
function describeAvailable() {
  const capacitors = packages => BASIC_CAPACITORS.filter(part => part.package === packages).map(part => `${faradsText(part.pF)}（${part.volts} V）`).join('、');
  return `电阻 0603（1%）：${[...BASIC_RESISTORS].map(ohmsText).join('、')}。电容 0603：${capacitors('0603')}。电容 0805：${capacitors('0805')}。`;
}

/**
 * UNI-ROYAL code: three significant digits and a multiplier, which is a power of ten from 0 upwards as a digit and
 * below that a letter (J is -1, K is -2, L is -3, M is -4). 10 kΩ -> 1002, 4.7 kΩ -> 4701, 178 Ω -> 1780,
 * 47 Ω -> 470J, 1 Ω -> 100K, the 0.3 Ω sense resistor of an LED driver -> 300L, 10 mΩ -> 100M. A jumper is 0000.
 * Asked on 2026-12-11, the library holds 0805W8F470JT5E at 47 Ω, 1206W4F200LT5E at 200 mΩ and 0603WAF0000T5E at 0 Ω.
 */
function resistanceCode(ohms) {
  if (!Number.isFinite(ohms) || ohms < 0) return null;
  if (ohms === 0) return '0000';
  const [mantissa, power] = ohms.toExponential(2).split('e');
  const exponent = Number(power) - 2;
  if (exponent < -4 || exponent > 9) return null;
  return String(Math.round(Number(mantissa) * 100)) + (exponent >= 0 ? exponent : 'JKLM'[-exponent - 1]);
}

/**
 * Capacitance code in pF: two mantissa digits plus the power of ten (100 nF -> 104, 10 µF -> 106). From 10 to 99 pF
 * the value is the two digits and the power is 0 (22 pF -> 220): the library holds CL10C220JB8NNNC and
 * CL10C120JB8NNNC, and a real run that gave a controller its crystal was told it held no 22 pF at all.
 */
function capacitanceCode(pF) {
  const digits = String(pF);
  if (/^\d{2}$/.test(digits)) return `${digits}0`;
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

// The micro sign and the Greek mu are how datasheets write 10 µF, and the model copies that into a design: a real
// run lost a circuit round to "10µF". The ohm sign may be left out. The library writes a sense resistor as "300mΩ".
const parseOhms = text => {
  const match = /^([\d.]+)\s*([kKMm]?)\s*Ω?$/.exec(String(text ?? '').trim());
  if (!match) return null;
  return Number(match[1]) * { '': 1, k: 1e3, K: 1e3, M: 1e6, m: 1e-3 }[match[2]];
};
const parseFarads = text => {
  const match = /^([\d.]+)\s*([uµμnp]?)F$/i.exec(String(text ?? '').trim());
  if (!match) return null;
  const unit = match[2].toLowerCase();
  return Number(match[1]) * { '': 1, u: 1e-6, µ: 1e-6, μ: 1e-6, n: 1e-9, p: 1e-12 }[unit];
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
    if (spec.polarised) {
      // A part of these series says so itself; its footprint is the can's, which does not spell the kind.
      const polarity = String(attributes['Polarity type'] ?? '');
      if (polarity && !/有极性|polar/i.test(polarity)) reasons.push(`不是有极性的电容（${polarity}）`);
    } else {
      // Without a dielectric of its own a capacitor still has to be a stable one: an X-class MLCC, or C0G for the
      // small values that only exist as basic parts in it; never Y5V or Z5U.
      const dielectric = String(attributes['Temperature Coefficient'] ?? '').toUpperCase();
      if (!(spec.dielectric ? dielectric.includes(spec.dielectric) : /^(X\d[A-Z]|C0G|NP0)$/.test(dielectric))) reasons.push(`介质 ${attributes['Temperature Coefficient'] ?? '未知'} 不是 ${spec.dielectric ?? 'X5R、X7R 一类'}`);
    }
  }
  if (!spec.polarised && !String(attributes['Supplier Footprint'] ?? '').includes(spec.package)) reasons.push(`封装 ${attributes['Supplier Footprint'] ?? '未知'} 不是 ${spec.package}`);
  const pins = (candidate.symbolPins ?? []).map(pin => String(pin.pinNumber)).sort();
  const pads = [...new Set((candidate.footprintPads ?? []).map(pad => String(pad.padNumber)))].sort();
  if (JSON.stringify(pins) !== JSON.stringify(['1', '2']) || JSON.stringify(pads) !== JSON.stringify(['1', '2'])) reasons.push('符号引脚或封装焊盘不是两个编号为 1、2 的焊盘');
  return reasons;
}

const isBasic = candidate => candidate.attributes?.['JLCPCB Part Class'] === 'Basic Part';

/**
 * Deterministic choice among what the library returned: a basic part that satisfies every constraint, else any
 * part that does. Basic parts are stocked and carry no loading fee, which is why they come first; it is not a
 * condition, because the requirement comes first (the user, 2026-12-11).
 */
function selectPassives(specs, libraryParts) {
  const byRef = new Map(libraryParts.map(part => [part.ref, part]));
  return specs.map(spec => {
    const candidates = byRef.get(spec.ref)?.candidates ?? [];
    const considered = candidates.map(candidate => ({ supplierPart: candidate.supplierPart, name: candidate.name, reasons: rejectionReasons(spec, candidate) }));
    const acceptable = candidates.filter(candidate => !rejectionReasons(spec, candidate).length);
    const winner = acceptable.find(isBasic) ?? acceptable[0] ?? null;
    return { ...spec, status: winner ? 'selected' : 'no_match', supplierPart: winner?.supplierPart ?? null, name: winner?.name ?? null, partClass: !winner ? null : isBasic(winner) ? 'basic' : 'extended', considered };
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
    if (!input || !Array.isArray(input.parts) || !input.parts.length || input.parts.some(part => !/^[A-Z]+\d+$/.test(part.ref ?? '')
      || !Array.isArray(part.candidates) || part.candidates.some(name => typeof name !== 'string')
      || (part.queries !== undefined && (!Array.isArray(part.queries) || part.queries.some(query => typeof query !== 'string')))
      || (!part.candidates.length && !part.queries?.length))) {
      throw new TypeError('selectPassives requires parts with a ref and candidate part names or family searches.');
    }
  },
  validateOutput(value, input) {
    if (value?.readOnly !== true || !Array.isArray(value.parts) || value.parts.length !== input.parts.length || value.parts.some((part, index) => part.ref !== input.parts[index].ref || !Array.isArray(part.candidates))) {
      throw new Error('selectPassives did not return library candidates for every part.');
    }
  },
});

/**
 * Read-only: let the Agent pick each passive from the live library. A capacitor the series known do not cover goes
 * to the library by name and by family search at once; one they cover but nothing named satisfied is searched in the
 * family as well, since the series known are a few of many. A spec nothing in the library satisfies is no_match.
 */
function selectPassivesFromLibrary(specs, { sessionId, executable = process.env.LCEDA_PRO_BIN || 'lceda-pro', invoke = spawnSync } = {}) {
  const ask = parts => parts.length
    ? createEdaActions({ sessionId, executable, invoke, contracts: { selectPassives: SELECT_PASSIVES } }).run('selectPassives', { parts }).parts
    : [];
  const request = spec => ({ ref: spec.ref, candidates: candidateNames(spec), queries: familyQueries(spec) });
  // A part nothing can be asked for, a resistor below 100 Ω say, is not asked for.
  const worthAsking = spec => candidateNames(spec).length || (!coveredBySeries(spec) && familyQueries(spec).length);
  let candidates = new Map(ask(specs.filter(worthAsking).map(spec => ({ ref: spec.ref, candidates: candidateNames(spec), queries: coveredBySeries(spec) ? [] : familyQueries(spec) }))).map(part => [part.ref, part.candidates]));
  let selection = selectPassives(specs, [...candidates].map(([ref, list]) => ({ ref, candidates: list })));
  const missed = specs.filter((spec, index) => spec.kind === 'capacitor' && selection[index].status !== 'selected' && coveredBySeries(spec));
  for (const part of ask(missed.map(request))) candidates.set(part.ref, [...(candidates.get(part.ref) ?? []), ...part.candidates]);
  const parts = [...candidates].map(([ref, list]) => ({ ref, candidates: list }));
  selection = selectPassives(specs, parts);
  return { status: selection.every(part => part.status === 'selected') ? 'selected' : 'no_match', parts: selection, library: { parts } };
}

module.exports = { BASIC_CAPACITORS, BASIC_RESISTORS, CAPACITOR_SERIES, ELECTROLYTIC, RESISTOR_SERIES, SELECT_PASSIVES, candidateNames, capacitanceCode, describeAvailable, describeFamily, familyQueries, nearestAvailable, parseFarads, parseOhms, resistanceCode, selectPassives, selectPassivesFromLibrary, unavailableAdvice, validBounds };
