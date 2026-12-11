'use strict';

const SCHEMA_VERSION = 3;
const SNAKE_CASE = /^[a-z][a-z0-9_]*$/;
const OPTIONAL_TEXT = value => value === null || (typeof value === 'string' && value.trim() !== '');

/**
 * Structural validation of a model-produced requirement, before any design work. It does not decide whether a
 * missing voltage matters: a board whose devices fix their own supply voltage needs no question, so that call
 * is left to the designer, which asks the user only when it cannot settle the design itself.
 */
function validateRequirements(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { status: 'invalid', errors: ['需求必须是 JSON 对象。'] };
  }

  const errors = [];
  if (input.schemaVersion !== SCHEMA_VERSION) errors.push(`schemaVersion 必须为 ${SCHEMA_VERSION}。`);
  if (typeof input.description !== 'string' || input.description.trim() === '') {
    errors.push('description 必须是非空字符串。');
  }
  if (!input.power || typeof input.power !== 'object' || Array.isArray(input.power)) {
    errors.push('power 必须是对象。');
  } else {
    const inputVoltage = input.power.inputVoltageV;
    if (inputVoltage != null && !(Number.isFinite(inputVoltage) && inputVoltage > 0 && inputVoltage < 1000)) errors.push('power.inputVoltageV 必须是大于 0 且小于 1000 的有限数值，或 null。');
    // A list: "5V 和 3.3V 两路" could not be written with a single voltage, so one of the rails went unchecked.
    const outputVoltages = input.power.outputVoltageV;
    if (!Array.isArray(outputVoltages) || outputVoltages.some(value => !(Number.isFinite(value) && value > 0 && value < 1000))) {
      errors.push('power.outputVoltageV 必须是数组，每一项是大于 0 且小于 1000 的有限数值；用户没有说输出电压时为空数组 []。');
    }
  }
  if (!Array.isArray(input.functions) || input.functions.length === 0) {
    errors.push('functions 必须是非空数组。');
  } else {
    input.functions.forEach((fn, index) => {
      if (typeof fn?.type !== 'string' || !SNAKE_CASE.test(fn.type)) errors.push(`functions[${index}].type 必须是 snake_case 功能 ID。`);
      if (!Number.isInteger(fn?.count) || fn.count < 1) errors.push(`functions[${index}].count 必须是正整数。`);
      if (!OPTIONAL_TEXT(fn?.device)) errors.push(`functions[${index}].device 必须是非空字符串或 null。`);
    });
  }
  if (!Array.isArray(input.connections)) {
    errors.push('connections 必须是数组。');
  } else {
    input.connections.forEach((link, index) => {
      for (const side of ['from', 'to']) {
        const end = link?.[side];
        if (!end || typeof end !== 'object' || Array.isArray(end) || (end.device === null && end.pin === null) ||
            !OPTIONAL_TEXT(end.device) || !OPTIONAL_TEXT(end.pin)) {
          errors.push(`connections[${index}].${side} 必须是 { device, pin }，device 和 pin 为非空字符串或 null，且至少一项非空。`);
        }
      }
    });
  }

  const constraints = input.constraints ?? {};
  if (!constraints || typeof constraints !== 'object' || Array.isArray(constraints)) {
    errors.push('constraints 必须是对象。');
  } else {
    const allowedConstraintKeys = new Set(['layers', 'interfaces', 'usbProgramming']);
    for (const key of Object.keys(constraints)) {
      if (!allowedConstraintKeys.has(key)) errors.push(`constraints.${key} 不是支持的约束字段。`);
    }
    if (constraints.layers != null && (!Number.isInteger(constraints.layers) || constraints.layers < 1)) {
      errors.push('constraints.layers 必须是正整数或 null。');
    }
    if (constraints.interfaces != null && (!Array.isArray(constraints.interfaces) ||
        constraints.interfaces.some(value => typeof value !== 'string' || value.trim() === ''))) {
      errors.push('constraints.interfaces 必须是字符串数组或 null。');
    }
    if (constraints.usbProgramming != null && typeof constraints.usbProgramming !== 'boolean') {
      errors.push('constraints.usbProgramming 必须是布尔值或 null。');
    }
  }
  if (errors.length) return { status: 'invalid', errors };

  const text = value => (value === null || value === undefined ? null : String(value).trim());
  return {
    status: 'ready',
    requirements: {
      schemaVersion: SCHEMA_VERSION,
      description: input.description.trim(),
      power: { inputVoltageV: input.power.inputVoltageV ?? null, outputVoltageV: [...input.power.outputVoltageV] },
      functions: input.functions.map(({ type, count, device }) => ({ type: type.trim(), count, device: text(device) })),
      connections: input.connections.map(({ from, to }) => ({
        from: { device: text(from.device), pin: text(from.pin) },
        to: { device: text(to.device), pin: text(to.pin) },
      })),
      constraints: input.constraints ?? {},
    },
  };
}

const endpointText = end => `${end.device ? `${end.device} 的 ` : ''}${end.pin ?? '任意引脚'}`;
const voltages = list => list.map(volts => `${volts} V`).join('、');

/** The requirement as readable lines: what the Agent shows the user, and what the designer has to satisfy. */
function describeRequirements(requirements) {
  return [
    ...requirements.functions.map((fn, index) => `功能 ${index}：${fn.type}${fn.device ? `（${fn.device}）` : ''} × ${fn.count}`),
    ...requirements.connections.map((link, index) => `连接 ${index}：${endpointText(link.from)} 接到 ${endpointText(link.to)}`),
    ...(requirements.power.inputVoltageV != null ? [`输入电压 ${requirements.power.inputVoltageV} V`] : []),
    ...(requirements.power.outputVoltageV.length ? [`输出电压 ${voltages(requirements.power.outputVoltageV)}`] : []),
  ];
}

const squash = value => String(value ?? '').toLowerCase().replace(/[\s\-_–—]/g, '');
/** The identifying token of a name as the user wrote it: its leading Latin-alphanumeric run, e.g. "ESP32-C3" or "任意 GPIO" -> "GPIO". */
const keyOf = value => { const match = /^\s*(?:[^\x00-\x7F]+\s*)*([A-Za-z0-9][A-Za-z0-9.+#_]*(?:-[A-Za-z0-9.+#_]+)*)/.exec(String(value ?? '')); return match ? match[1] : String(value ?? '').trim(); };
/** Whether a name as the user wrote it (case, spaces, and hyphens ignored) appears in any of the given names. */
const mentions = (needle, ...haystacks) => {
  const key = squash(keyOf(needle));
  return key.length > 0 && haystacks.some(haystack => squash(haystack).includes(key));
};

/**
 * Check every user requirement against a netlist, so "ALERT 接 GPIO" is verified pin by pin instead of trusted.
 * `netlist` is { ref: { pin: net } } as the EDA read it back or as a design declares it; `devices` is
 * { ref: { name, description, facts, pins: { pin: pinName } } }; `bindings` is the designer's own mapping from
 * requirement items to refs and pins; `rails` is the design's [{ net, voltageV }].
 */
function checkRequirements(requirements, { netlist, devices, bindings, rails }) {
  const checks = [];
  const netsOf = ref => Object.values(netlist?.[ref] ?? {});
  const wired = ref => netsOf(ref).some(Boolean);

  requirements.functions.forEach((fn, index) => {
    const bound = (bindings?.functions ?? []).filter(item => item?.index === index);
    const refs = Array.isArray(bound[0]?.refs) ? bound[0].refs : [];
    // A device the user named by what it is ("LED") may not carry that word in its part number, so what its own
    // datasheet says about it counts as its name too.
    const named = refs.filter(ref => fn.device && mentions(fn.device, devices?.[ref]?.name, devices?.[ref]?.description, devices?.[ref]?.facts));
    const problems = [];
    if (bound.length !== 1) problems.push('设计没有为这条功能恰好给出一条绑定');
    if (!refs.length) problems.push('没有绑定任何器件');
    if (refs.some(ref => !netlist?.[ref])) problems.push(`绑定了网表里不存在的器件：${refs.filter(ref => !netlist?.[ref]).join('、')}`);
    if (refs.some(ref => netlist?.[ref] && !wired(ref))) problems.push(`绑定的器件没有接线：${refs.filter(ref => netlist?.[ref] && !wired(ref)).join('、')}`);
    if (fn.device ? named.length < fn.count : refs.length < fn.count) {
      problems.push(fn.device ? `只有 ${named.length} 个绑定器件的名称与“${fn.device}”相符，需要 ${fn.count} 个` : `只绑定了 ${refs.length} 个器件，需要 ${fn.count} 个`);
    }
    checks.push({
      id: `functions[${index}]`,
      text: `功能 ${index}：${fn.type}${fn.device ? `（${fn.device}）` : ''} × ${fn.count}`,
      ok: problems.length === 0,
      evidence: problems.length ? problems.join('；') : `由 ${refs.join('、')} 实现`,
    });
  });

  requirements.connections.forEach((link, index) => {
    const bound = (bindings?.connections ?? []).filter(item => item?.index === index);
    const sides = [['from', link.from], ['to', link.to]].map(([side, end]) => {
      const [ref, pin] = String(bound[0]?.[side] ?? '').split('.');
      return { side, ref, pin, end };
    });
    const problems = [];
    if (bound.length !== 1) problems.push('设计没有为这条连接要求恰好给出一条绑定');
    for (const { side, ref, pin, end } of sides) {
      const device = devices?.[ref];
      if (!netlist?.[ref] || !Object.hasOwn(netlist[ref], pin)) problems.push(`${side} 绑定的引脚 ${ref}.${pin} 不在网表里`);
      if (end.device && !(device && mentions(end.device, device.name, device.description, device.facts))) problems.push(`${side} 绑定器件 ${ref} 的名称与“${end.device}”不符`);
      if (end.pin && device && !(device.pins && mentions(end.pin, device.pins[pin]))) problems.push(`${side} 绑定的引脚 ${ref}.${pin} 名称与“${end.pin}”不符`);
    }
    if (!problems.length && !(netlist[sides[0].ref][sides[0].pin] && netlist[sides[0].ref][sides[0].pin] === netlist[sides[1].ref][sides[1].pin])) {
      problems.push(`${sides[0].ref}.${sides[0].pin} 在网络 ${netlist[sides[0].ref][sides[0].pin] || '（未连接）'}，${sides[1].ref}.${sides[1].pin} 在网络 ${netlist[sides[1].ref][sides[1].pin] || '（未连接）'}，不在同一个网络`);
    }
    checks.push({
      id: `connections[${index}]`,
      text: `连接 ${index}：${endpointText(link.from)} 接到 ${endpointText(link.to)}`,
      ok: problems.length === 0,
      evidence: problems.length ? problems.join('；') : `${sides[0].ref}.${sides[0].pin} 与 ${sides[1].ref}.${sides[1].pin} 同在网络 ${netlist[sides[0].ref][sides[0].pin]}`,
    });
  });

  const pinsOn = rail => Object.values(netlist ?? {}).flatMap(nets => Object.values(nets)).filter(net => net === rail.net).length;
  // Every voltage has to be a rail that at least two pins sit on: a floating binding does not count.
  for (const [label, wanted] of [['输入电压', [requirements.power.inputVoltageV].filter(Boolean)], ['输出电压', requirements.power.outputVoltageV]]) {
    if (!wanted.length) continue;
    const found = wanted.map(volts => (rails ?? []).find(item => Math.abs(item.voltageV - volts) <= 0.05 && pinsOn(item) >= 2) ?? null);
    checks.push({
      id: `power.${label}`,
      text: `${label} ${voltages(wanted)}`,
      ok: found.every(Boolean),
      evidence: found.every(Boolean)
        ? found.map(rail => `${rail.net}（${rail.voltageV} V，${pinsOn(rail)} 个引脚）`).join('、')
        : `缺少 ${voltages(wanted.filter((_volts, index) => !found[index]))} 的电源轨；设计里的电源轨：${(rails ?? []).map(item => `${item.net} ${item.voltageV} V`).join('、') || '无'}`,
    });
  }
  return { ok: checks.every(check => check.ok), checks };
}

module.exports = { SCHEMA_VERSION, checkRequirements, describeRequirements, mentions, validateRequirements };
