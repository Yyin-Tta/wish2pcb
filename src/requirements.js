'use strict';

const SCHEMA_VERSION = 4;
// The type of a function is an ID the requirement is read by, not something a user sees: however the model writes it is
// made into one ID here. It used to be sent back for not being snake_case, and a key-and-LED board of 2026-12-18 ended
// "invalid" over the writing of one ID, three times running, after its designer had got the circuit right.
const typeId = value => String(value).trim().toLowerCase().replace(/[\s\-./:,，、;；()（）]+/g, '_').replace(/[^a-z0-9_一-鿿]+/g, '').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
const TYPE_ID = /^[a-z0-9一-鿿][a-z0-9_一-鿿]*$/;
const OPTIONAL_TEXT = value => value === null || (typeof value === 'string' && value.trim() !== '');
// Interfaces made of several signals, or ports: a name no single pin carries.
const BUS_NAME = /^(?:i2c|iic|twi|spi|qspi|uart|usart|usb|can|jtag|rs-?232|rs-?485|rs-?422|串口|以太网)\d*$/i;

/**
 * Structural validation of a model-produced requirement, before any design work. It does not decide whether a
 * missing voltage matters: a board whose devices fix their own supply voltage needs no question, so that call
 * is left to the designer, which asks the user only when it cannot settle the design itself.
 */
// How one header and one switch are sized: by its pins, by its cores, and by its positions. Read as numbers of parts on
// 2026-12-17, "8 针排针引出" had a design refused for binding two headers where eight were wanted, and the designer
// then stood eight two-pin sockets in for one header; "4 针排针引出", "4 位拨码开关输入" and "4 芯连接器引出" went
// the same way. Digits of a display are left alone: eight digit positions are met with eight displays, which is
// what was asked for, and so are cores of a cable.
const PIN_COUNT = /(?<![\d.])(\d+|[一二两三四五六七八九十])\s*(针|芯|位)([一-龥]{0,8})/g;
const CHINESE_NUMBER = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
/** The numbers the user's words give as pins of a header or connector, or positions of a switch, each with the noun that follows. */
const pinCounts = (text = '') => [...String(text).matchAll(PIN_COUNT)]
  // Pins of anything, cores of anything but a cable or a chip, and the positions of a switch; digits of a display are
  // left to be counted as displays.
  .filter(match => match[2] === '针' || (match[2] === '芯' && !/线|^片/.test(match[3])) || /^(?:拨码)?开关/.test(match[3]) && !/^数码/.test(match[3]))
  // "四针排针和八位数码管": the noun ends where the next thing is listed.
  .map(match => { const noun = match[3].split(/和|与|及|或/)[0]; const number = CHINESE_NUMBER[match[1]] ?? Number(match[1]); return { number, noun, phrase: `${number} ${match[2]}${noun}` }; });
// How many digits a display shows: "8 位数码管". Read on 2026-12-18 as eight of the chip the display is made with:
// "用 MAX7219 做一个 8 位数码管显示模块" became seven_segment_display（MAX7219）× 8, the designer was told to put
// eight MAX7219 on the board, and the sheet could not hold them.
const DIGIT_COUNT = /(?<![\d.])(\d+|[一二两三四五六七八九十])\s*位\s*(数码管|数码显示|数显|显示|digit)/gi;
// A kind of housing or connector. An end of a wiring request that is one says how wires are brought out, not which pin
// goes to which: "控制信号 接到 2.54mm 排针" and "每路电机 接到 5.0mm 2P 接线端子" were written down from a motor
// driver board's wish on 2026-12-17, and no pin of any part could be bound to either end.
const HOUSING = /排针|排母|针座|母座|公座|接线端子|螺钉端子|端子|插座|插头|连接器|接头|header|terminal|connector|socket|plug|\d+(?:\.\d+)?\s*mm|\b\d+\s*[pP]\b|\b\d+\s*pin\b/i;

/**
 * Hold what the parser wrote to the rules, with the user's own words beside it (`requestText` and the answers given
 * to the Agent's questions): some of what was written can only be judged against them.
 */
function validateRequirements(input, { requestText = '', answers = [], originalRequest = null } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { status: 'invalid', errors: ['需求必须是 JSON 对象。'] };
  }

  const errors = [];
  const said = Array.isArray(answers) ? `${requestText ?? ''}\n${answers.join('\n')}` : '';
  const sizedByPins = pinCounts(said);
  // Everything the user wrote: the request, the request a revision is a revision of, and the answers. A name in a
  // wiring requirement that is nowhere in it was not asked for. With no words to read, nothing is claimed.
  const words = squash([originalRequest ?? '', said].join('\n')).trim();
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
    // A current the user asked for is what the devices on the output rails have to be known to supply.
    const outputCurrent = input.power.outputCurrentA;
    if (outputCurrent != null && !(Number.isFinite(outputCurrent) && outputCurrent > 0 && outputCurrent < 1000)) errors.push('power.outputCurrentA 必须是大于 0 且小于 1000 的有限数值（单位 A），或 null。');
    // "输出 5–24 V 可调" is one output over a range, not two outputs: without this the two ends were held to be two
    // rails, and a real run of a boost module wrote the same net twice to satisfy it.
    const adjustable = input.power.adjustableOutputV;
    if (adjustable != null && (typeof adjustable !== 'object' || Array.isArray(adjustable) || !Number.isFinite(adjustable.min) || !Number.isFinite(adjustable.max) || !(adjustable.min > 0 && adjustable.min < adjustable.max && adjustable.max < 1000))) {
      errors.push('power.adjustableOutputV 必须是 { min, max }（可调输出电压的最低值和最高值，单位 V，min 小于 max），或 null。');
    }
  }
  if (!Array.isArray(input.functions) || input.functions.length === 0) {
    errors.push('functions 必须是非空数组。');
  } else {
    input.functions.forEach((fn, index) => {
      if (typeof fn?.type !== 'string' || fn.type.trim() === '' || !TYPE_ID.test(typeId(fn.type))) errors.push(`functions[${index}].type 必须是非空的功能 ID（如 indicator_led、mcu_esp32c3）。`);
      else fn.type = typeId(fn.type);
      if (!Number.isInteger(fn?.count) || fn.count < 1) errors.push(`functions[${index}].count 必须是正整数。`);
      else if (fn.count > 1) {
        // The function this number was written for: the one naming the noun that follows it, or with no device named,
        // the one whose type is a header, a switch or a connector.
        const pins = sizedByPins.find(({ number, noun }) => number === fn.count && (fn.device ? noun.includes(fn.device) || fn.device.includes(noun) : /header|pin|dip|switch|connector|terminal/i.test(fn.type)));
        if (pins) errors.push(`functions[${index}].count：原文里的“${pins.phrase}”数的是${/ 位/.test(pins.phrase) ? '拨位' : / 芯/.test(pins.phrase) ? '芯数' : '针脚'}，不是器件的个数。这样的器件只有一个：count 记 1，针数或位数写进 type（如 pin_header_8pin、connector_4pin、dip_switch_4pos）。`);
        else {
        // Digits are a number of digits: eight of them are met with eight displays or with one 8-digit display, never
        // with eight of the driver chip.
        const digits = [...`${requestText ?? ''}\n${Array.isArray(answers) ? answers.join('\n') : ''}`.matchAll(DIGIT_COUNT)].find(match => (CHINESE_NUMBER[match[1]] ?? Number(match[1])) === fn.count);
        if (digits && fn.device && /\d/.test(fn.device)) errors.push(`functions[${index}]：原文里的“${digits[0].replace(/\s+/g, ' ')}”数的是显示的位数，不是器件的个数；${fn.device} 是用来做它的芯片，不是要装在板上的 ${fn.count} 个器件。count 记这个数时 device 只能是被数的东西（如“数码管”）；或者记成一条功能（type 写明 ${fn.count} 位，count 记 1，device 填 null）。${fn.device} 另记一条功能，count 记 1。`);
        }
      }
      if (!OPTIONAL_TEXT(fn?.device)) errors.push(`functions[${index}].device 必须是非空字符串或 null。`);
      // A list is no device name: "能直接给 STC、STM32、ESP32 下载程序" became one function with all three as its
      // device on 2026-12-11, and nothing on the board could be bound to it.
      else if (/[,，、;；]/.test(fn.device)) errors.push(`functions[${index}].device“${fn.device}”列了不止一个名称：device 只写用户点名、要装在这块板上的一个器件；板子要驱动或配合的板外东西（要下载程序的单片机、灯带、电机）不是 device，由 type 表达，device 填 null。`);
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
        } else if (end.pin != null && /任意|任一|随便|\bany\b/i.test(end.pin)) {
          // "任意引脚" names no pin. A motor driver board lost its design rounds to "MCU 排针 的任意引脚 接到 RZ7899 的任意引脚",
          // written down from an answer that only said where the control signals would come from.
          errors.push(`connections[${index}].${side}.pin“${end.pin}”不是具体的引脚。接线要求只在用户明确说了把哪个引脚（或器件）接到哪个引脚（或器件）时才写，pin 按原文写具体名称；用户只是说明信号从哪里来、由什么提供时，不是接线要求。`);
        } else if (/[()（）]/.test(`${end.device ?? ''}${end.pin ?? ''}`)) {
          // "RXD（目标板串口）" is an explanation, not a name no pin on the board can match.
          errors.push(`connections[${index}].${side} 里不要带括号里的说明：device 和 pin 只写名称本身，按原文填；用户只是说明接到哪里时，不是接线要求。`);
        } else if (end.pin != null && HOUSING.test(end.pin.trim())) {
          errors.push(`connections[${index}].${side}.pin“${end.pin}”说的是用哪种连接器把线引出去，不是把哪个引脚接到哪个引脚：这不是接线要求，删掉这一条；用什么连接器引出是功能，写进 functions（如 control_signal_header、motor_terminal、power_terminal）。`);
        } else if (end.pin != null && BUS_NAME.test(end.pin.trim())) {
          // "I2C 温度传感器" was written down as "温度传感器 的 I2C 接到 ESP32-C3 的 I2C". No pin of either part is
          // called I2C, and the designer, asked to bind one, asked the user which pins to use (2026-12-17).
          errors.push(`connections[${index}].${side}.pin“${end.pin}”是接口（总线）的名称，不是引脚：用户只是说板子用到这个接口（如“I2C 温度传感器”）时，不是接线要求，不写进 connections；用户明确说了把哪个引脚接到哪个引脚时才写，pin 按原文写引脚名（如 SDA、SCL、TX、GPIO4）。`);
        } else if (words && [end.device, end.pin].some(name => name != null && !words.includes(squash(keyOf(name))))) {
          // A wiring requirement is the user's own. Asked for a board with a key and two lights, on 2026-12-18, the
          // parser read "红色 LED 做电源指示" and "按住按键时 LED 点亮" as three connections, one of them to a pin
          // called GPIO that the user never wrote: the designer was held to them for three rounds, and then asked the
          // user whether pin names had to match literally.
          const unsaid = [end.device, end.pin].filter(name => name != null && !words.includes(squash(keyOf(name))));
          errors.push(`connections[${index}].${side} 里的“${unsaid.join('”“')}”在用户原话里没有出现：接线要求只记用户明确说出的接法，device、pin 按原文写；用户只是描述一个器件起什么作用、什么时候动作时，那是功能，不是接线要求，删掉这一条。`);
        }
      }
      // "SCL 接到 SCL" with no part on either side says nothing about what is wired to what. The designer met it by
      // binding one pin to both ends, and the check passed on that (2026-12-17).
      const [from, to] = [link?.from, link?.to];
      if (from && to && typeof from === 'object' && typeof to === 'object' && from.pin != null && String(from.pin).trim() === String(to.pin ?? '').trim() && String(from.device ?? '').trim() === String(to.device ?? '').trim()) {
        errors.push(`connections[${index}] 的两端相同（“${from.pin}”接到“${from.pin}”），没有说明把哪个器件的引脚接到哪个器件的引脚：用户明确要求接线时，写明两端的器件；用户只是提到信号或接口的名称时，不是接线要求，删掉这一条。`);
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
      // Records from before adjustable outputs were kept carry no range: it is null for them.
      power: {
        inputVoltageV: input.power.inputVoltageV ?? null, outputVoltageV: [...input.power.outputVoltageV], outputCurrentA: input.power.outputCurrentA ?? null,
        adjustableOutputV: input.power.adjustableOutputV ? { min: input.power.adjustableOutputV.min, max: input.power.adjustableOutputV.max } : null,
      },
      functions: input.functions.map(({ type, count, device }) => ({ type: typeId(type), count, device: text(device) })),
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
    ...(requirements.power.adjustableOutputV ? [`输出电压 ${requirements.power.adjustableOutputV.min}–${requirements.power.adjustableOutputV.max} V 可调（一路输出，电压在这个范围里调）`]
      : requirements.power.outputVoltageV.length ? [`输出电压 ${voltages(requirements.power.outputVoltageV)}`] : []),
    ...(requirements.power.outputCurrentA != null ? [`输出电流 ${requirements.power.outputCurrentA} A`] : []),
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
 * requirement items to refs and pins; `rails` is the design's [{ net, voltageV, adjustableV? }].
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
    // One pin bound to both ends is on a net with itself, and connects nothing.
    if (!problems.length && sides[0].ref === sides[1].ref && sides[0].pin === sides[1].pin) problems.push(`两端绑定到了同一个引脚 ${sides[0].ref}.${sides[0].pin}，没有连接任何东西`);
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
  // A rail that at least two pins sit on. An adjustable one covers every voltage in its range: "5–24 V 可调" is one
  // output, and both of its ends are found on it. A real run of a boost module wrote the same net twice, once at
  // each end, to satisfy a check that took them for two rails.
  const live = rail => Boolean(rail) && pinsOn(rail) >= 2;
  const adjustable = rail => Array.isArray(rail?.adjustableV) && rail.adjustableV.length === 2 && rail.adjustableV.every(Number.isFinite) && rail.adjustableV[0] < rail.adjustableV[1];
  const covers = (rail, volts) => live(rail) && adjustable(rail) && rail.adjustableV[0] - 1e-6 <= volts && volts <= rail.adjustableV[1] + 1e-6;
  // Within the range the user wants adjustable, the adjustable output rail is the one that answers an output voltage,
  // even where another rail sits at that voltage: the 5 V end of a 5–24 V range is not the 5 V input rail. The input
  // voltage is looked for where it is, first: a real run had its 5 V input "found" on the adjustable output.
  const range = requirements.power.adjustableOutputV;
  const inRange = volts => Boolean(range) && range.min - 1e-6 <= volts && volts <= range.max + 1e-6;
  const exactFor = volts => (rails ?? []).find(item => live(item) && Math.abs(item.voltageV - volts) <= 0.05) ?? null;
  const railFor = volts => (inRange(volts) ? (rails ?? []).find(item => covers(item, volts)) : undefined)
    ?? exactFor(volts) ?? (rails ?? []).find(item => covers(item, volts)) ?? null;
  const rangeOf = rail => `${rail.adjustableV[0]}–${rail.adjustableV[1]} V`;
  const railText = (rail, volts) => covers(rail, volts) && Math.abs(rail.voltageV - volts) > 0.05 ? `${rail.net}（可调 ${rangeOf(rail)}，${pinsOn(rail)} 个引脚）` : `${rail.net}（${rail.voltageV} V，${pinsOn(rail)} 个引脚）`;
  const railsText = () => (rails ?? []).map(item => `${item.net} ${item.voltageV} V${adjustable(item) ? `（可调 ${rangeOf(item)}）` : ''}`).join('、') || '无';
  // Every voltage has to be a rail that at least two pins sit on: a floating binding does not count.
  for (const [label, wanted] of [['输入电压', [requirements.power.inputVoltageV].filter(Boolean)], ['输出电压', requirements.power.outputVoltageV]]) {
    if (!wanted.length) continue;
    const found = wanted.map(label === '输入电压' ? volts => exactFor(volts) ?? railFor(volts) : railFor);
    checks.push({
      id: `power.${label}`,
      text: `${label} ${voltages(wanted)}`,
      ok: found.every(Boolean),
      evidence: found.every(Boolean) ? found.map((rail, index) => railText(rail, wanted[index])).join('、')
        : `缺少 ${voltages(wanted.filter((_volts, index) => !found[index]))} 的电源轨；设计里的电源轨：${railsText()}`,
    });
  }
  // An output the user wants adjustable has to be one rail over that range, adjusted by a part that is itself
  // adjustable (a potentiometer), on the rail or on a net of the device that feeds it. A divider of fixed resistors
  // is not adjustable, whatever the rail says.
  if (range) {
    const rail = (rails ?? []).find(item => covers(item, range.min) && covers(item, range.max)) ?? null;
    const ADJUSTER = /电位器|电位计|变阻器|potentiometer|trimmer|rheostat|3362|3296|3386|RV0?9|RK0?9|RK16|WH0?6|PTV09/i;
    // What the Agent shows of a part: its names, and what its datasheet says (a joined string in the designer's map of the parts).
    const wordsOf = ref => `${devices?.[ref]?.name ?? ''} ${devices?.[ref]?.description ?? ''} ${Array.isArray(devices?.[ref]?.facts) ? devices[ref].facts.map(fact => `${fact.topic} ${fact.value}`).join(' ') : String(devices?.[ref]?.facts ?? '')}`;
    const onRail = rail ? Object.keys(netlist ?? {}).filter(ref => netsOf(ref).includes(rail.net)) : [];
    const sources = onRail.filter(ref => devices?.[ref]?.category === 'power_supply');
    const touched = new Set([rail?.net, ...sources.flatMap(netsOf)]);
    const adjusters = rail ? Object.keys(netlist ?? {}).filter(ref => ADJUSTER.test(wordsOf(ref)) && netsOf(ref).some(net => touched.has(net))) : [];
    checks.push({
      id: 'power.输出可调',
      text: `输出电压 ${range.min}–${range.max} V 可调`,
      ok: Boolean(rail) && adjusters.length > 0,
      evidence: !rail ? `设计里没有可调范围覆盖 ${range.min}–${range.max} V 的输出电源轨（可调的输出写一条电源轨，带上 adjustableV）；设计里的电源轨：${railsText()}`
        : adjusters.length ? `${rail.net}：可调 ${rangeOf(rail)}，由 ${adjusters.join('、')} 调节`
        : `${rail.net}：可调 ${rangeOf(rail)}，但这条电源轨和稳压器的网络上没有可调的器件（电位器）`,
    });
  }
  // A current the user named is checked on every output rail. One device has to be known to supply it, by what its
  // datasheet says it can deliver, and it has to reach the rail through a pin that carries power out of it: directly,
  // or across an inductor or a diode, as a switching regulator does. Its supply, enable or feedback pin tied to the
  // rail does not count (a real run got past the check that way), and neither does a part with no known rating.
  // A real run also tied a second regulator to the rail for no other reason than to carry a name the user had asked
  // for: so a rail has exactly one device feeding it, and that device is the one held to the name.
  const current = requirements.power.outputCurrentA;
  if (current != null) {
    const enough = milliamps => milliamps >= current * 1000 - 1e-6;
    const boundTo = index => (bindings?.functions ?? []).filter(item => item?.index === index).flatMap(item => Array.isArray(item.refs) ? item.refs : []);
    // Nets joined by an inductor or a diode are one rail for this check.
    const joined = new Map();
    const root = net => {
      let top = net;
      while (joined.has(top)) top = joined.get(top);
      for (let hop = net; hop !== top;) { const next = joined.get(hop); joined.set(hop, top); hop = next; }
      return top;
    };
    for (const [ref, pins] of Object.entries(netlist ?? {})) {
      const ends = Object.values(pins ?? {}).filter(Boolean);
      if (ends.length === 2 && ['inductor', 'diode'].includes(devices?.[ref]?.category) && root(ends[0]) !== root(ends[1])) joined.set(root(ends[0]), root(ends[1]));
    }
    const on = net => Object.entries(netlist ?? {}).flatMap(([ref, pins]) => Object.entries(pins ?? {}).filter(([, name]) => name && root(name) === root(net)).map(([pin]) => ({ ref, pin })));
    const railsWanted = (rails ?? []).filter(rail => live(rail) && requirements.power.outputVoltageV.some(volts => railFor(volts) === rail));
    // Where the user gave a current and no output voltage (an adjustable output whose range nobody asked for: a real
    // run of an LM2596 module, 2026-12-14, was refused here on every round), the rails a regulator feeds through a pin
    // that carries power out of it are the outputs.
    const fedRails = (rails ?? []).filter(rail => live(rail) && on(rail.net).some(({ ref, pin }) => Number.isFinite(devices?.[ref]?.outputCurrentMA) && ['output', 'other'].includes(devices[ref].pinKinds?.[pin])));
    const perRail = (railsWanted.length ? railsWanted : fedRails).map(rail => {
      const pins = on(rail.net);
      const rated = pins.filter(({ ref }) => Number.isFinite(devices?.[ref]?.outputCurrentMA));
      const feeding = [...new Set(rated.filter(({ ref, pin }) => ['output', 'other'].includes(devices[ref].pinKinds?.[pin])).map(({ ref }) => ref))];
      // The functions that name a device and are matched, among their bound parts, only by regulators are the ones
      // the rail has to answer to. A function whose named device is a module, a sensor or a connector is about what
      // sits on the rail, not about what may feed it.
      const namesOf = ref => [devices?.[ref]?.name, devices?.[ref]?.description, devices?.[ref]?.facts];
      const named = requirements.functions.flatMap((fn, index) => {
        const matching = boundTo(index).filter(ref => devices?.[ref] && mentions(fn.device, ...namesOf(ref)));
        return fn.device && matching.length && matching.every(ref => ['power_supply', 'charger'].includes(devices[ref].category)) ? [{ device: fn.device, refs: boundTo(index) }] : [];
      });
      return { rail, pins, rated, feeding, named };
    });
    const verdict = ({ rail, pins, rated, feeding, named }) => {
      const list = refs => [...new Set(refs)].join('、');
      if (!rated.length) return { ok: false, text: `${rail.net}：上面的器件 ${list(pins.map(({ ref }) => ref))} 都没有可核对的额定输出电流` };
      if (!feeding.length) return { ok: false, text: `${rail.net}：${list(rated.map(({ ref }) => ref))} 有已知的额定输出电流，但它们的输出引脚没有接到这条电源轨上（直接接，或只经过电感、二极管；供电、使能、反馈这类引脚接在上面不算）` };
      if (feeding.length > 1) return { ok: false, text: `${rail.net}：${list(feeding)} 的输出接在了同一条电源轨上；一条电源轨只能由一个器件供电` };
      const [source] = feeding;
      const said = `${source} 的${devices[source].outputCurrentTopic ?? '额定输出电流'} ${devices[source].outputCurrentMA} mA`;
      const owner = named.find(({ refs }) => refs.includes(source));
      if (owner && !mentions(owner.device, devices[source].name, devices[source].description, devices[source].facts)) return { ok: false, text: `${rail.net}：由 ${source} 供电，但需求点名的是“${owner.device}”，这个器件的名称对不上` };
      if (named.length && !owner) return { ok: false, text: `${rail.net}：由 ${source} 供电，但需求点名了“${list(named.map(item => item.device))}”，${source} 没有绑定到这条功能上` };
      if (!enough(devices[source].outputCurrentMA)) return { ok: false, text: `${rail.net}：${said}，不到 ${current} A` };
      return { ok: true, text: `${rail.net}：${said}` };
    };
    const verdicts = perRail.map(verdict);
    checks.push({
      id: 'power.输出电流',
      text: `输出电流 ${current} A`,
      ok: verdicts.length > 0 && verdicts.every(item => item.ok),
      evidence: !verdicts.length ? '需求说了输出电流，设计里却没有可以作为输出的电源轨' : verdicts.map(item => item.text).join('；'),
    });
  }
  // What the Agent learned before it kept a category for a part is recognised by what it calls itself.
  const isConnector = info => Boolean(info) && (info.category === 'connector' || (info.category == null && /connector|连接器|排针|排母|插座|插头|端子|header|socket|plug|terminal|type-?c/i.test(`${info.name ?? ''} ${info.description ?? ''}`)));
  // A USB or Type-C port carries 5 V by standard, and a socket wired as a sink only ever sees 5 V.
  const isUsbPort = info => /usb|type-?c/i.test(`${info.name ?? ''} ${info.description ?? ''}`);
  const connectorsOn = rail => rail ? [...new Set(Object.entries(netlist ?? {}).filter(([ref, pins]) => Object.values(pins ?? {}).includes(rail.net) && isConnector(devices?.[ref])).map(([ref]) => ref))] : [];
  // A board whose job is to supply power has to get that power out: every output rail has to reach a connector.
  // A real run delivered a 3.3 V module whose output was a net with three capacitors on it and nothing to connect to.
  if (requirements.functions.some(fn => /power_supply|power_board|power_module|regulat|buck|boost|convert|dcdc|step_?down|step_?up/i.test(fn.type)) && requirements.power.outputVoltageV.length) {
    // A USB or Type-C port is no way to bring another voltage out (a real run put the 3.3 V output on a Type-C
    // socket to pass this check). An adjustable rail is asked for once, however many of its voltages the user named.
    const seen = new Set();
    const reached = requirements.power.outputVoltageV.map(volts => ({ volts, rail: railFor(volts) })).filter(({ volts, rail }) => {
      const key = rail ? rail.net : `missing ${volts}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map(({ volts, rail }) => {
      const onRail = connectorsOn(rail);
      // What the rail puts out, by what the design says of it: a range if it is adjustable, its voltage otherwise.
      const offered = adjustable(rail) && Math.abs(rail.voltageV - volts) > 0.05 ? { text: `可调 ${rangeOf(rail)} 的输出`, notFiveVolt: rail.adjustableV[1] > 5.25 || rail.adjustableV[0] < 4.75 } : { text: voltages([volts]), notFiveVolt: Math.abs(volts - 5) > 0.25 };
      const connectors = onRail.filter(ref => !(offered.notFiveVolt && isUsbPort(devices[ref])));
      return { rail, connectors, usbPorts: onRail.filter(ref => offered.notFiveVolt && isUsbPort(devices[ref])), offered: offered.text };
    });
    const out = ({ rail, connectors, usbPorts, offered }) => !rail ? `缺少 ${offered} 的电源轨`
      : connectors.length ? `${rail.net}：${connectors.join('、')}`
      : usbPorts.length ? `${rail.net}：只连到了 USB 或 Type-C 口（${usbPorts.join('、')}），USB 口按标准只出 5 V，不能用来引出 ${offered}；请用排针、接线端子或普通插座引出`
      : `${rail.net}：没有连到任何连接器，板外接不到`;
    checks.push({ id: 'power.输出引出', text: '输出引出到板外', ok: reached.every(item => item.connectors.length), evidence: reached.map(out).join('；') });
  }
  // An input voltage the user named has to have a way in. A real run of "wide input, with a Type-C socket on the
  // board" recorded 24 V and delivered a board whose only input was that socket, wired as a 5 V sink: the 24 V the
  // user asked for could not be applied to it. A 5 V input may come in through a USB or Type-C port.
  const input = requirements.power.inputVoltageV;
  if (input != null && Math.abs(input - 5) > 0.25) {
    const rail = (rails ?? []).find(item => Math.abs(item.voltageV - input) <= 0.05 && pinsOn(item) >= 2) ?? null;
    const onRail = connectorsOn(rail);
    const sockets = onRail.filter(ref => isUsbPort(devices[ref]));
    const connectors = onRail.filter(ref => !isUsbPort(devices[ref]));
    checks.push({
      id: 'power.输入引出', text: '输入电压从板外接入', ok: connectors.length > 0,
      evidence: !rail ? `缺少 ${voltages([input])} 的电源轨`
        : connectors.length ? `${rail.net}：${connectors.join('、')}`
        : sockets.length ? `${rail.net}：只连到了 USB 或 Type-C 口（${sockets.join('、')}），这样的口按标准只进 5 V，用户说的 ${voltages([input])} 输入接不进来；请加一个接线端子或排针，把这路输入接进来`
        : `${rail.net}：没有连到任何连接器，用户说的 ${voltages([input])} 输入从板外接不进来`,
    });
  }
  return { ok: checks.every(check => check.ok), checks };
}

module.exports = { SCHEMA_VERSION, checkRequirements, describeRequirements, mentions, pinCounts, validateRequirements };
