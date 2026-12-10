'use strict';

const { createResponsesParser } = require('./openai-responses');
const { AUDITED_DEVICES, KNOWN_FUNCTION_IDS, loadLearnedDevices } = require('./device-knowledge');
const { routableNets, validateDesignIr } = require('./design-ir');
const { CAPACITOR_SERIES, RESISTOR_SERIES, candidateNames, parseFarads, parseOhms, selectPassivesFromLibrary } = require('./passive-selection');
const { placementIssues, padRectangles } = require('./placement-check');
const { readLibraryFootprints } = require('./footprint-verification');

const MAX_ROUNDS = 5;
const LAYOUT_CLEARANCE_MIL = 30; // spacing the layout itself must keep between pads of different components
const EDGE_MARGIN_MIL = 20;
const ANTENNA_KEEPOUT_MIN_MIL = 380;
const SCHEMATIC_ROWS = [160, 420, 680];

/** Audited knowledge in the shape the designer and the validators share. */
function auditedCatalog() {
  const byPart = supplierPart => AUDITED_DEVICES.find(device => device.supplierPart === supplierPart);
  const esp = byPart('C41349510');
  const sht = byPart('C77361');
  const ldo = byPart('C404027');
  const espKind = signal => (signal === 'GND' ? 'ground' : signal === '3V3' ? 'power' : signal === 'NC' ? 'nc' : 'io');
  const shtKind = { SDA: 'io', SCL: 'io', ADDR: 'input', ALERT: 'output', VDD: 'power', nRESET: 'input', R: 'ground', VSS: 'ground', EPAD: 'ground' };
  return [
    {
      supplierPart: esp.supplierPart, name: esp.name, description: 'ESP32-C3 Wi-Fi / 蓝牙模组（4 MB flash，内置 USB Serial/JTAG）',
      supplyV: { min: esp.supply.minV, max: esp.supply.maxV },
      pins: Object.entries(esp.pins).map(([number, signal]) => ({ number, name: signal, kind: espKind(signal), ...(signal === 'EN' ? { mustConnect: true } : {}) })),
      facts: [
        { topic: '使能 EN', value: esp.enable.note },
        { topic: '电源', value: `外部电源应能提供 ≥${esp.supply.externalSupplyMinA} A；3V3 去耦 ${esp.decouplingNF.map(nF => nF / 1000).join(' µF 与 ')} µF 并联到地，靠近模组` },
        { topic: '启动 strap', value: `${esp.straps.GPIO9}；${esp.straps.GPIO8}；${esp.straps.GPIO2}。默认配置即为 SPI 启动` },
        { topic: 'USB', value: `GPIO18（焊盘 ${esp.usb.dMinusPad}）=USB_D-，GPIO19（焊盘 ${esp.usb.dPlusPad}）=USB_D+，可直接接 USB 连接器` },
        { topic: 'UART', value: `RXD0=焊盘 ${esp.uart.rxdPad}，TXD0=焊盘 ${esp.uart.txdPad}` },
        { topic: '可用 GPIO', value: `${esp.freeGpios.join('、')} 不承担 strap、USB、UART、JTAG 功能` },
        { topic: '天线', value: '天线在焊盘 36-48、50、53 一端；旋转 0° 时朝 +Y。天线下方和前方板面不能铺铜、走线或放器件，须朝板边放置并留净空区' },
      ],
      antenna: { pads: [...esp.antenna.pads], side: esp.antenna.side },
    },
    {
      supplierPart: sht.supplierPart, name: sht.name, description: 'SHT30 I2C 温湿度传感器（DFN-8 带central pad）',
      supplyV: { min: sht.supply.minV, max: sht.supply.maxV },
      pins: Object.entries(sht.pins).map(([number, rule]) => ({ number, name: rule.name, kind: shtKind[rule.name], ...(['ADDR', 'R'].includes(rule.name) ? { mustConnect: true } : {}) })),
      facts: [
        { topic: '去耦', value: `${sht.decouplingNF} nF 去耦，尽量靠近传感器` },
        { topic: '地址', value: 'ADDR 不得悬空；接 VSS 为 0x44，接 VDD 为 0x45' },
        { topic: 'I2C', value: `SDA、SCL 为开漏，需要上拉电阻；最高 ${sht.i2cMaxHz / 1e6} MHz` },
        { topic: '其他引脚', value: 'ALERT 不用时悬空；nRESET 不用时悬空；引脚 7（R）与中央焊盘接 VSS' },
      ],
    },
    { supplierPart: ldo.supplierPart, name: ldo.name, description: ldo.description, supplyV: ldo.inputV, pins: ldo.pins.map(pin => ({ ...pin })), facts: [] },
  ];
}

/** Devices the Agent learned from datasheets, once their pins lined up with the library symbol. */
function learnedCatalog() {
  return loadLearnedDevices().filter(entry => entry.crossCheck?.status === 'match').map(entry => ({
    supplierPart: entry.supplierPart,
    name: entry.manufacturerPart ?? entry.title ?? entry.supplierPart,
    description: entry.title ?? entry.knowledge?.documentTitle ?? null,
    supplyV: entry.knowledge?.supplyV ? { min: entry.knowledge.supplyV.min, max: entry.knowledge.supplyV.max } : null,
    pins: (entry.knowledge?.pins ?? []).map(pin => ({ number: String(pin.number), name: pin.name, kind: pin.kind })),
    facts: (entry.knowledge?.facts ?? []).map(fact => ({ topic: fact.topic, value: fact.value })),
  }));
}

const catalogForModel = catalog => catalog.map(({ antenna, ...device }) => ({ ...device, ...(antenna ? { antenna: `焊盘 ${antenna.pads.join('、')} 在天线一端（旋转 0° 时朝 +Y）` } : {}) }));

const PASSIVE_HINT = `电阻：${Object.keys(RESISTOR_SERIES).join('、')}（1%）；电容：${Object.keys(CAPACITOR_SERIES).join('、')}。容值和阻值须能写成 3 位以内有效数字的代码（如 10kΩ、4.7kΩ、100nF、1uF、10uF）。`;

const PART_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['supplierPart', 'kind', 'value', 'package'],
  properties: { supplierPart: { type: ['string', 'null'] }, kind: { type: ['string', 'null'] }, value: { type: ['string', 'null'] }, package: { type: ['string', 'null'] } },
};
const CIRCUIT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['summary', 'power', 'nets', 'components'],
  properties: {
    summary: { type: 'string' },
    power: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['net', 'voltageV'], properties: { net: { type: 'string' }, voltageV: { type: 'number' } } } },
    nets: { type: 'array', items: { type: 'string' } },
    components: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ref', 'part', 'connections'], properties: {
      ref: { type: 'string' }, part: PART_SCHEMA,
      connections: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['pin', 'net'], properties: { pin: { type: 'string' }, net: { type: ['string', 'null'] } } } },
    } } },
  },
};
const BOUNDS_SCHEMA = { type: 'object', additionalProperties: false, required: ['left', 'right', 'bottom', 'top'], properties: { left: { type: 'number' }, right: { type: 'number' }, bottom: { type: 'number' }, top: { type: 'number' } } };
const LAYOUT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['outline', 'keepouts', 'placements'],
  properties: {
    outline: BOUNDS_SCHEMA,
    keepouts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'left', 'right', 'bottom', 'top'], properties: { name: { type: 'string' }, left: { type: 'number' }, right: { type: 'number' }, bottom: { type: 'number' }, top: { type: 'number' } } } },
    placements: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ref', 'x', 'y', 'rotation'], properties: { ref: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, rotation: { type: 'integer' } } } },
  },
};

const CIRCUIT_INSTRUCTIONS = [
  '你是 wish2pcb 的硬件设计者。根据用户需求，用“可用器件”和两脚无源器件（电阻、电容）设计完整电路，只输出 JSON：',
  '- summary：一句话设计说明。power：每条电源轨的网络名和电压。nets：全部网络名；公共地统一叫 GND。',
  '- components：每个器件一条。part：库内器件填 supplierPart；电阻/电容填 kind（resistor 或 capacitor）、value（如 10kΩ、100nF）、package（如 0603、0805）。',
  '- connections：该器件的每一个引脚必须且只能出现一次；pin 为引脚编号，net 为网络名，不用的引脚 net 填 null。',
  '校验器会逐条检查下面的规则，错误会反馈给你：',
  '1. 每个器件的引脚编号必须与可用器件里列出的引脚完全一致，不能多也不能少。',
  '2. kind=nc 的引脚 net 必须为 null；标注 mustConnect 的引脚不能为 null。',
  '3. kind=power 的引脚必须接在 power 里声明过电压的电源轨上，且电压在该器件的 supplyV 范围内（supplyV 也可能是器件自身压降，只对 power 引脚校验）。',
  '4. 所有 kind=ground 的引脚接同一个地网络。',
  '5. 每个网络至少连接两个引脚。',
  '6. 按各器件 facts 里的数据手册要求补齐外围电路（去耦、上拉、复位或使能电路、连接器的 CC 电阻等）。',
  '7. 实现用户要求的全部功能，包括用户在对话回答里补充的要求；需求没提的接口不要凭空添加。',
  '需求里的功能 ID 含义见 input.requirement.functions。无源器件可选系列见 input.passives。',
  '如果 input 里有 feedback，那是上一版设计没有通过的校验错误或 EDA 运行错误，请逐条修正后输出完整的新设计。只输出 JSON。',
].join('\n');

const LAYOUT_INSTRUCTIONS = [
  '你是 wish2pcb 的 PCB 布局者。根据器件封装数据放置全部器件并给出板框，只输出 JSON（单位 mil，x 向右、y 向上）：',
  '- outline：矩形板框 {left,right,bottom,top}。',
  '- keepouts：禁止铺铜、走线和放器件的区域，含 name；有天线要求时必须定义一个 name 为 antenna 的区域。',
  '- placements：每个器件一条 {ref,x,y,rotation}；rotation 只能是 0、90、180、270，焊盘多于两个的器件只能用 0 或 180。',
  '几何校验器会用真实封装焊盘检查下面的规则，错误会反馈给你：',
  `1. 不同器件的焊盘之间至少留 ${LAYOUT_CLEARANCE_MIL} mil。2. 所有焊盘在板框内，距板边至少 ${EDGE_MARGIN_MIL} mil。3. 器件焊盘不得落入 keepout。`,
  `4. 有天线要求的器件：天线端焊盘必须朝向板框的上边或下边，该侧定义 name 为 antenna 的 keepout（高度至少 ${ANTENNA_KEEPOUT_MIN_MIL} mil、宽度覆盖天线焊盘），天线焊盘本身不得落入 keepout。`,
  '5. 发热器件（稳压器、模组）远离温度传感器；去耦电容靠近其供电的器件；接插件靠板边。',
  '封装数据给出旋转 0° 时焊盘相对器件锚点的范围：halfX、halfY 是焊盘离锚点的最大距离。如果 input 里有 feedback，那是上一版布局没有通过的校验错误或布线后 DRC 违规，请修正后输出完整的新布局。只输出 JSON。',
].join('\n');

/** A passive as the model wrote it, normalised for the library selection rules. */
function passiveSpec(part, ref, errors) {
  const ohms = part.kind === 'resistor' ? parseOhms(part.value) : null;
  const farads = part.kind === 'capacitor' ? parseFarads(part.value) : null;
  const pF = farads === null ? null : Math.round(farads * 1e12);
  if ((part.kind === 'resistor' && ohms === null) || (part.kind === 'capacitor' && (pF === null || Math.abs(farads * 1e12 - pF) > 1e-6))) {
    errors.push(`${ref}: 无法识别的${part.kind === 'resistor' ? '阻值' : '容值'} ${part.value}；请写成 10kΩ、4.7kΩ、100nF、1uF 这样的形式。`);
    return null;
  }
  return { kind: part.kind, ohms, pF, package: part.package || '0603', ...(part.kind === 'capacitor' ? { dielectric: null } : {}) };
}
const describePassive = spec => `${spec.package} ${spec.kind === 'resistor' ? `${spec.ohms} Ω` : `${spec.pF} pF`}`;

/** Everything a deterministic check can demand from a model-designed circuit, using the device knowledge. */
function validateCircuit(circuit, catalog) {
  const errors = [];
  const devices = new Map(catalog.map(device => [device.supplierPart, device]));
  const power = new Map((circuit.power ?? []).map(rail => [rail.net, rail.voltageV]));
  const nets = new Set(circuit.nets ?? []);
  const components = Array.isArray(circuit.components) ? circuit.components : [];
  if (!components.length) errors.push('components 不能为空。');
  const refs = new Set();
  const netPins = new Map();
  const grounds = [];
  const passives = new Map();
  components.forEach((component, index) => {
    const label = component?.ref ?? `components[${index}]`;
    if (!/^[A-Z]+\d+$/.test(component?.ref ?? '')) errors.push(`${label}: ref 必须形如 U1、R2、C3。`);
    else if (refs.has(component.ref)) errors.push(`${label}: ref 重复。`);
    else refs.add(component.ref);
    const part = component?.part ?? {};
    const pins = new Map();
    for (const connection of Array.isArray(component?.connections) ? component.connections : []) {
      const pin = String(connection?.pin ?? '');
      if (pins.has(pin)) errors.push(`${label}: 引脚 ${pin} 重复出现。`);
      pins.set(pin, connection?.net ?? null);
    }
    let expected;
    if (part.supplierPart) {
      const device = devices.get(part.supplierPart);
      if (!device) {
        errors.push(`${label}: 器件 ${part.supplierPart} 不在可用器件里，Agent 还没有它的引脚知识；请改用可用器件。`);
        return;
      }
      expected = new Map(device.pins.map(pin => [String(pin.number), pin]));
      for (const [pin, info] of expected) {
        const net = pins.get(pin);
        if (!pins.has(pin)) errors.push(`${label}: 缺少引脚 ${pin}（${info.name}）的连接声明。`);
        else if (info.kind === 'nc' && net != null) errors.push(`${label}: 引脚 ${pin}（${info.name}）数据手册标为 NC，必须填 null。`);
        else if (info.mustConnect && net == null) errors.push(`${label}: 引脚 ${pin}（${info.name}）不能悬空，必须接到一个网络。`);
        else if (info.kind === 'power' && net != null) {
          if (!power.has(net)) errors.push(`${label}: 电源引脚 ${pin}（${info.name}）所在网络 ${net} 没有在 power 里声明电压。`);
          else if (device.supplyV && !(power.get(net) >= device.supplyV.min && power.get(net) <= device.supplyV.max)) {
            errors.push(`${label}: 引脚 ${pin}（${info.name}）接在 ${power.get(net)} V 的 ${net} 上，超出该器件的供电范围 ${device.supplyV.min}–${device.supplyV.max} V。`);
          }
        }
        if (net != null && info.kind === 'ground') grounds.push([component.ref, net]);
      }
    } else if (part.kind === 'resistor' || part.kind === 'capacitor') {
      expected = new Map([['1', {}], ['2', {}]]);
      const spec = passiveSpec(part, label, errors);
      if (spec) passives.set(component.ref, spec);
    } else {
      errors.push(`${label}: part 必须给出库内器件的 supplierPart，或 kind 为 resistor/capacitor 的无源器件。`);
      expected = new Map();
    }
    for (const [pin, net] of pins) {
      if (!expected.has(pin)) errors.push(`${label}: 引脚 ${pin} 不存在；可用引脚为 ${[...expected.keys()].join('、') || '1、2'}。`);
      if (net != null) {
        if (!nets.has(net)) errors.push(`${label}: 引脚 ${pin} 引用了没有在 nets 里声明的网络 ${net}。`);
        if (!netPins.has(net)) netPins.set(net, []);
        netPins.get(net).push(`${component.ref}.${pin}`);
      }
    }
  });
  for (const net of nets) {
    const on = netPins.get(net) ?? [];
    if (on.length < 2) errors.push(`网络 ${net} 只连接了 ${on.length} 个引脚${on.length ? `（${on.join('、')}）` : ''}；每个网络至少要有两个引脚。`);
  }
  if (new Set(grounds.map(([, net]) => net)).size > 1) errors.push(`接地引脚没有接同一个地网络：${grounds.map(([ref, net]) => `${ref}→${net}`).join('，')}。`);
  for (const rail of circuit.power ?? []) {
    if (!nets.has(rail.net)) errors.push(`power 里的电源轨 ${rail.net} 没有出现在 nets 中。`);
    else if (!(Number.isFinite(rail.voltageV) && rail.voltageV >= 0 && rail.voltageV < 1000)) errors.push(`电源轨 ${rail.net} 的电压无效。`);
  }
  return { errors, passives };
}

const overlaps = (pad, box) => pad.x + pad.halfW > box.left && pad.x - pad.halfW < box.right && pad.y + pad.halfH > box.bottom && pad.y - pad.halfH < box.top;

/** The layout against real library footprints and the antenna rule, before anything is written to the EDA. */
function validateLayout(layout, circuit, footprints, catalog) {
  const errors = [];
  const outline = layout?.outline ?? {};
  if (!['left', 'right', 'bottom', 'top'].every(key => Number.isFinite(outline[key])) || !(outline.left < outline.right && outline.bottom < outline.top)) errors.push('outline 需要是 left < right、bottom < top 的矩形。');
  const byPart = new Map(footprints.map(device => [device.partNumber, device]));
  const antennas = new Map(catalog.filter(device => device.antenna).map(device => [device.supplierPart, device]));
  const padsOf = new Map();
  const keepouts = Array.isArray(layout?.keepouts) ? layout.keepouts : [];
  const placements = Array.isArray(layout?.placements) ? layout.placements : [];
  for (const component of circuit.components ?? []) {
    const placement = placements.find(item => item.ref === component.ref);
    const device = byPart.get(component.supplierPart);
    if (!placement || !['x', 'y'].every(key => Number.isFinite(placement[key])) || ![0, 90, 180, 270].includes(placement.rotation)) {
      errors.push(`${component.ref}: 需要 {ref,x,y,rotation}，rotation 只能是 0、90、180、270。`);
      continue;
    }
    if (!device) continue;
    if (placement.rotation % 180 !== 0 && (device.footprintPads?.length ?? 0) > 2) errors.push(`${component.ref}: 焊盘多于两个的器件只能旋转 0 或 180。`);
    const pads = padRectangles(device, placement.rotation).map(pad => ({ ...pad, x: pad.x + placement.x, y: pad.y + placement.y }));
    padsOf.set(component.ref, { pads, placement, antenna: antennas.get(component.supplierPart) ?? null });
  }
  for (const ref of placements.map(item => item.ref)) {
    if (!(circuit.components ?? []).some(component => component.ref === ref)) errors.push(`placements 里的 ${ref} 不在电路中。`);
    else if (!padsOf.has(ref)) errors.push(`${ref}: 没有可用封装数据。`);
  }
  if (errors.length) return { errors, antenna: null };
  const ir = {
    components: circuit.components.filter(component => padsOf.has(component.ref)).map(component => ({ ref: component.ref })),
    pcb: { outline, placements: Object.fromEntries([...padsOf].map(([ref, { placement }]) => [ref, placement])) },
  };
  for (const issue of placementIssues(ir, footprints, { clearanceMil: LAYOUT_CLEARANCE_MIL, edgeMarginMil: EDGE_MARGIN_MIL })) {
    errors.push(issue.kind === 'pad_clearance' ? `${issue.refs.join(' 与 ')} 的焊盘只相隔 ${issue.gapMil} mil（${issue.pads}），至少需要 ${LAYOUT_CLEARANCE_MIL} mil。`
      : issue.kind === 'pad_outside_outline' ? `${issue.ref} 的焊盘 ${issue.pad} 超出板框或距板边不足 ${EDGE_MARGIN_MIL} mil。` : `${issue.ref}: 库里没有器件 ${issue.supplierPart} 的封装数据。`);
  }
  for (const box of keepouts) {
    if (!(box.name && ['left', 'right', 'bottom', 'top'].every(key => Number.isFinite(box[key])) && box.left < box.right && box.bottom < box.top)) errors.push(`keepout ${box.name ?? '(未命名)'} 需要是 left < right、bottom < top 的矩形。`);
    for (const [ref, { pads, antenna }] of padsOf) {
      if (antenna) continue;
      if (pads.some(pad => overlaps(pad, box))) errors.push(`${ref} 的焊盘落入了净空区 ${box.name}。`);
    }
  }
  let antenna = null;
  for (const [ref, { pads, antenna: facts, placement }] of padsOf) {
    if (!facts) continue;
    const box = keepouts.find(item => item.name === 'antenna');
    if (!box) {
      errors.push(`${ref} 有天线，需要定义 name 为 antenna 的净空区。`);
      continue;
    }
    const numbers = new Set(facts.pads);
    const near = pads.filter(pad => numbers.has(pad.padNumber));
    const far = pads.filter(pad => !numbers.has(pad.padNumber));
    const edge = box.top === outline.top ? 'top' : box.bottom === outline.bottom ? 'bottom' : null;
    const toward = edge === 'bottom' ? Math.max(...near.map(pad => pad.y)) < Math.min(...far.map(pad => pad.y)) : Math.min(...near.map(pad => pad.y)) > Math.max(...far.map(pad => pad.y));
    if (!edge) errors.push(`antenna 净空区必须贴着板框的上边或下边（${ref} 的天线要朝板边）。`);
    else if (box.top - box.bottom < ANTENNA_KEEPOUT_MIN_MIL) errors.push(`antenna 净空区高度只有 ${Math.round(box.top - box.bottom)} mil，至少 ${ANTENNA_KEEPOUT_MIN_MIL} mil。`);
    if (!near.length) errors.push(`${ref}: 找不到天线焊盘 ${facts.pads.join('、')}。`);
    else {
      if (near.some(pad => overlaps(pad, box))) errors.push(`${ref} 的天线焊盘落入了 antenna 净空区；请把器件移开或缩小净空区。`);
      if (box.right - box.left < Math.max(...near.map(pad => pad.x)) - Math.min(...near.map(pad => pad.x))) errors.push('antenna 净空区的宽度没有覆盖天线焊盘的跨度。');
      if (edge && !toward) errors.push(`${ref} 的天线端（焊盘 ${facts.pads[0]}–${facts.pads.at(-1)}）没有朝向 antenna 净空区；请调整 rotation。`);
    }
    const reach = { x: Math.ceil(Math.max(...pads.map(pad => Math.abs(pad.x - placement.x) + pad.halfW))) + 30, y: Math.ceil(Math.max(...pads.map(pad => Math.abs(pad.y - placement.y) + pad.halfH))) + 30 };
    antenna = { ref, pads: facts.pads, keepout: 'antenna', reach };
  }
  return { errors, antenna };
}

/** Symbols on a grid: the tallest symbols go in the lowest row so they stay inside the sheet frame. */
function schematicLayout(components, footprints) {
  const byPart = new Map(footprints.map(device => [device.partNumber, device]));
  const extent = (component, axis) => Math.max(20, ...(byPart.get(component.supplierPart)?.symbolPins ?? []).map(pin => Math.abs(pin[axis])));
  const ordered = [...components].sort((a, b) => extent(b, 'y') - extent(a, 'y') || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
  const columns = Math.max(1, Math.ceil(ordered.length / SCHEMATIC_ROWS.length));
  return Object.fromEntries(ordered.map((component, index) => [component.ref, {
    x: 120 + Math.round((index % columns) * (980 / Math.max(1, columns - 1))),
    y: SCHEMATIC_ROWS[Math.min(SCHEMATIC_ROWS.length - 1, Math.floor(index / columns))],
  }]));
}

/** The model's circuit and layout as a design IR the shared EDA executor can run. */
function toDesignIr(circuit, { passives, layout, footprints, antenna, summary }) {
  const ground = circuit.nets.find(net => /^gnd$/i.test(net));
  const power = new Map((circuit.power ?? []).map(rail => [rail.net, rail.voltageV]));
  const components = circuit.components.map(component => ({
    ref: component.ref,
    supplierPart: passives.get(component.ref)?.supplierPart ?? component.part.supplierPart,
    placement: schematicLayout(circuit.components, footprints)[component.ref],
    connections: component.connections.map(connection => ({ symbolPin: String(connection.pin), netlistPins: [String(connection.pin)], ...(connection.net == null ? { type: 'no_connect' } : { type: 'net', net: connection.net }) })),
  }));
  const ir = {
    schema: 'wish2pcb.design-ir',
    version: 1,
    designId: `model-designed-${Date.now().toString(36)}`,
    templateId: 'model-designed-v1',
    blocks: [{ id: 'design', type: 'model_designed', componentRefs: components.map(component => component.ref), ports: {} }],
    rails: (circuit.power ?? []).map(rail => ({ name: rail.net, kind: 'power', nominalVoltageV: rail.voltageV })),
    nets: circuit.nets.map(name => ({ name, kind: power.has(name) ? 'power' : name === ground ? 'ground' : 'signal', ...(power.has(name) ? { nominalVoltageV: power.get(name) } : {}) })),
    components,
    pcb: {
      units: 'mil',
      outline: layout.outline,
      placements: Object.fromEntries(layout.placements.map(placement => [placement.ref, { x: placement.x, y: placement.y, rotation: placement.rotation }])),
      routeNets: routableNets({ components }),
      keepouts: layout.keepouts ?? [],
      ...(antenna ? { antenna } : {}),
    },
    scope: {
      level: 'schematic_and_pcb',
      designStatus: 'provisional',
      unresolved: [
        '电路由模型根据器件知识设计，通过了确定性规则校验、EDA 回读和 DRC，但没有经过独立的工程审核。',
        '净空区只按几何事后核对，EDA 里没有建立规则区域；USB 阻抗、ESD、热和库存未签核。',
        '本 IR 不表示可投板或已完成实板验证。',
      ],
    },
    source: { designer: 'model', summary },
  };
  return ir;
}

/**
 * Model-driven designer: the model designs the circuit and the layout; deterministic validators, the live
 * library footprints, and EDA results are fed back to it until the design passes. No circuit is hardcoded.
 */
function createDesigner({ sessionId, executable, invoke, apiKey = process.env.OPENAI_API_KEY, model = process.env.OPENAI_MODEL, baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1', fetchImpl = fetch, timeoutMs = 180000, maxRounds = MAX_ROUNDS } = {}) {
  const catalog = [...auditedCatalog(), ...learnedCatalog()];
  const ask = (schema, name, instructions, context) => createResponsesParser({ apiKey, model, baseUrl, fetchImpl, timeoutMs, schema, schemaName: name, instructions, input: () => JSON.stringify(context) })(null);

  return async function design(requirements, { requestText, feedback = [] } = {}) {
    const history = [];
    const requirement = { text: requestText, ...requirements, functionMeanings: Object.fromEntries(KNOWN_FUNCTION_IDS) };
    // Circuit: design, validate against the device knowledge, resolve passives in the live library, repeat.
    let circuit; let passives; let circuitStatus = 'design_failed'; let errors = feedback;
    for (let attempt = 1; attempt <= maxRounds; attempt += 1) {
      circuit = await ask(CIRCUIT_SCHEMA, 'wish2pcb_circuit', CIRCUIT_INSTRUCTIONS, { requirement, catalog: catalogForModel(catalog), passives: PASSIVE_HINT, feedback: errors });
      const validation = validateCircuit(circuit ?? {}, catalog);
      errors = validation.errors;
      passives = new Map();
      if (!errors.length) {
        const specs = [...new Map([...validation.passives].map(([ref, spec]) => [JSON.stringify([spec.kind, spec.ohms, spec.pF, spec.package]), { ...spec, ref }])).values()];
        const selection = specs.length ? selectPassivesFromLibrary(specs, { sessionId, executable, invoke }) : { parts: [] };
        for (const [ref, spec] of validation.passives) {
          const chosen = selection.parts.find(part => part.kind === spec.kind && part.ohms === spec.ohms && part.pF === spec.pF && part.package === spec.package && part.status === 'selected');
          if (chosen) passives.set(ref, { ...spec, supplierPart: chosen.supplierPart, name: chosen.name });
          else errors.push(`${ref}: 基础库里找不到 ${describePassive(spec)} 的无源器件；请换封装或阻值/容值。可选系列：${PASSIVE_HINT}`);
        }
      }
      history.push({ stage: 'circuit', attempt, errors });
      if (!errors.length) { circuitStatus = 'planned'; break; }
    }
    if (circuitStatus !== 'planned') return { status: 'design_failed', stage: 'circuit', circuit, errors, history };

    // Layout: real library footprints, then design and validate until the geometry passes.
    const parts = [...new Set(circuit.components.map(component => passives.get(component.ref)?.supplierPart ?? component.part.supplierPart))];
    const footprints = readLibraryFootprints(parts, { sessionId, executable, invoke }).devices;
    const byPart = new Map(footprints.map(device => [device.partNumber, device]));
    const context = circuit.components.map(component => {
      const device = byPart.get(passives.get(component.ref)?.supplierPart ?? component.part.supplierPart);
      const x = Math.max(0, ...(device?.footprintPads ?? []).map(pad => Math.abs(pad.x) + pad.width / 2));
      const y = Math.max(0, ...(device?.footprintPads ?? []).map(pad => Math.abs(pad.y) + pad.height / 2));
      const antenna = catalog.find(entry => entry.supplierPart === device?.partNumber)?.antenna;
      return { ref: component.ref, part: passives.get(component.ref)?.name ?? device?.name, pads: device?.footprintPads?.length ?? 0, halfX: Math.round(x), halfY: Math.round(y), ...(antenna ? { antenna: `焊盘 ${antenna.pads.join('、')} 是天线端，旋转 0° 时朝 +Y` } : {}) };
    });
    let layout; let antenna; let layoutStatus = 'design_failed'; errors = [];
    for (let attempt = 1; attempt <= maxRounds; attempt += 1) {
      layout = await ask(LAYOUT_SCHEMA, 'wish2pcb_layout', LAYOUT_INSTRUCTIONS, { components: context, feedback: errors });
      const validation = validateLayout(layout, circuit, footprints, catalog);
      ({ errors, antenna } = validation);
      history.push({ stage: 'layout', attempt, errors });
      if (!errors.length) { layoutStatus = 'planned'; break; }
    }
    if (layoutStatus !== 'planned') return { status: 'design_failed', stage: 'layout', circuit, layout, errors, history };

    const designPlan = toDesignIr(circuit, { passives, layout, footprints, antenna, summary: circuit.summary });
    const ir = validateDesignIr(designPlan);
    if (ir.status !== 'ready') return { status: 'design_failed', stage: 'design_ir', circuit, layout, errors: ir.errors, history };
    return {
      status: 'planned',
      designPlan,
      design: {
        summary: circuit.summary,
        history,
        passives: [...passives].map(([ref, part]) => ({ ref, ...part })),
        catalogUsed: circuit.components.filter(component => component.part.supplierPart).map(component => component.part.supplierPart),
      },
    };
  };

  return design;
}

module.exports = { auditedCatalog, createDesigner, learnedCatalog, validateCircuit };
