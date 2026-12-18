'use strict';

const fs = require('node:fs');
const { createResponsesParser } = require('./openai-responses');
const { AUDITED_DEVICES, REVIEWED_ENTRIES, knownEntries, nameLearnedDevice } = require('./device-knowledge');
const { compileExpectedNetlist, routableNets, validateDesignIr } = require('./design-ir');
const { checkRequirements, describeRequirements, mentions } = require('./requirements');
const { CAPACITOR_SERIES, ELECTROLYTIC, RESISTOR_SERIES, describeAvailable, describeFamily, parseFarads, parseOhms, selectPassivesFromLibrary, unavailableAdvice } = require('./passive-selection');
const { HEADER_INSTEAD, HEADER_POSITIONS, describeHeader, headerAdvice, headerEntry, headerSpec, plainHeaderNeed, selectHeadersFromLibrary } = require('./header-selection');
const { placementIssues, padRectangles, rectangleGap, outsideOutline } = require('./placement-check');
const { readLibraryFootprints } = require('./footprint-verification');
const { diffDesigns, diffPlacement, scopeErrors } = require('./revision');
const { createDeviceLearner, notFoundMessage } = require('./device-learning');

const MAX_ROUNDS = 5;
const CAPACITOR_VOLTAGE_MARGIN = 2; // MLCCs lose capacitance under DC bias: rate them for twice the rail they touch
const LAYOUT_CLEARANCE_MIL = 30; // spacing the layout itself must keep between pads of different components
const EDGE_MARGIN_MIL = 20;
const ANTENNA_KEEPOUT_MIN_MIL = 380;
// How close a decoupling capacitor, or a part that serves one device, has to be to that device; how far a
// temperature or humidity sensor has to be from what heats up. Nearest pads to nearest pads.
const NEAR_MIL = 300;
const APART_MIL = 400;
// One grid step of slack either way: a connector set 399 mil from what it has to keep 400 from cost a run a round.
const PROXIMITY_TOLERANCE_MIL = 5;
// The Agent brings a part next to its device when the model set it down up to this many reaches away; farther, the model moves it.
const GATHER_LIMIT_FACTOR = 3;
// From this layout round on, pairs the model declared itself are let through unmet; in the last round every relation is.
const LENIENT_FROM_ROUND = 3;
const HEATING_CATEGORIES = Object.freeze(['power_supply', 'charger']);
// The default schematic sheet, measured against its DRC on 2026-12-10: about 1170 x 800 mil, and a symbol's
// bounding box reaches 10-30 mil beyond its pin ends. Pin ends, lead wires included, stay inside this box.
const SHEET = Object.freeze({ left: 40, right: 1120, bottom: 40, top: 770, centreX: 580 });
const SCHEMATIC_GAP_MIL = 60;
// Between the top of one row's tallest symbol and the bottom of the next row's lowest one.
const SCHEMATIC_ROW_GAP_MIL = 40;
const SCHEMATIC_LEAD_MIL = 30;
// Pins and wire ends sit on the sheet's grid, which is 5 mil: a terminal block whose two pins sit 5 mil either side
// of its anchor draws without a warning, and anchors rounded to whole mils drew 19 of them in one real run.
const SCHEMATIC_GRID_MIL = 5;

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
      category: 'load', heats: true,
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
      category: 'load', sensesTemperature: true,
      supplyV: { min: sht.supply.minV, max: sht.supply.maxV },
      pins: Object.entries(sht.pins).map(([number, rule]) => ({ number, name: rule.name, kind: shtKind[rule.name], ...(['ADDR', 'R'].includes(rule.name) ? { mustConnect: true } : {}) })),
      facts: [
        { topic: '去耦', value: `${sht.decouplingNF} nF 去耦，尽量靠近传感器` },
        { topic: '地址', value: 'ADDR 不得悬空；接 VSS 为 0x44，接 VDD 为 0x45' },
        { topic: 'I2C', value: `SDA、SCL 为开漏，需要上拉电阻；最高 ${sht.i2cMaxHz / 1e6} MHz` },
        { topic: '其他引脚', value: 'ALERT 不用时悬空；nRESET 不用时悬空；引脚 7（R）与中央焊盘接 VSS' },
      ],
    },
    // What the regulator is known to deliver, from its datasheet: a current the user asks for is checked against it.
    { supplierPart: ldo.supplierPart, name: ldo.name, description: ldo.description, category: 'power_supply', heats: true, supplyV: ldo.inputV, pins: ldo.pins.map(pin => ({ ...pin })), facts: [], outputCurrentMA: ldo.currentMA, outputCurrentTopic: '输出电流' },
  ];
}

/** Devices the Agent learned, once their pins lined up with the library symbol: from a datasheet, or (marked `unverified`) from the symbol and the model's knowledge of the part. */
function learnedCatalog(entries = knownEntries()) {
  return entries.filter(entry => entry.crossCheck?.status === 'match').map(entry => {
    const unverified = entry.unverified === true;
    return {
      supplierPart: entry.supplierPart,
      name: entry.manufacturerPart ?? entry.title ?? entry.supplierPart,
      // The title the library gives a part is often its number alone (GL5528A（10-15K）); what its datasheet calls
      // itself says what it is (GL55 系列光敏电阻规格书), and a requirement asking for "光敏电阻" has to recognise it:
      // on 2026-12-17 a light sensor board was refused five rounds long for a photoresistor that was one.
      // What the user called it comes last, so that a requirement asking for "电位器" recognises the 3296W learned for it.
      description: [entry.title, entry.knowledge?.documentTitle, ...(entry.userNames ?? []), ...(unverified ? ['器件库没有它的数据手册：按库里的符号和模型的器件知识学会，未经数据手册核对'] : [])].filter(Boolean).join('；') || null,
      category: entry.knowledge?.category ?? null,
      // A regulator or a charger is what a temperature sensor is kept away from.
      ...(HEATING_CATEGORIES.includes(entry.knowledge?.category) ? { heats: true } : {}),
      supplyV: entry.knowledge?.supplyV ? { min: entry.knowledge.supplyV.min, max: entry.knowledge.supplyV.max } : null,
      pins: (entry.knowledge?.pins ?? []).map(pin => ({ number: String(pin.number), name: pin.name, kind: pin.kind })),
      facts: (entry.knowledge?.facts ?? []).map(fact => ({ topic: fact.topic, value: fact.value })),
      // A current the user asked for is checked against what a datasheet says a part delivers, and nothing else.
      outputCurrentMA: !unverified && Number.isFinite(entry.knowledge?.outputCurrent?.milliamps) ? entry.knowledge.outputCurrent.milliamps : null,
      outputCurrentTopic: entry.knowledge?.outputCurrent?.topic ?? null,
      // How a pin sets the output voltage, for the divider on it to be checked against the rail it feeds. Only from a
      // datasheet: learnt from a symbol alone, the reference would be the model's memory.
      ...(!unverified && Number.isFinite(entry.knowledge?.feedback?.referenceV) && entry.knowledge.feedback.referenceV > 0 && entry.knowledge.feedback.pin != null
        ? { feedback: { pin: String(entry.knowledge.feedback.pin), referenceV: entry.knowledge.feedback.referenceV, byDivider: entry.knowledge.feedback.byDivider !== false } } : {}),
      ...(unverified ? { unverified: true } : {}),
    };
  });
}

const catalogForModel = catalog => catalog.map(({ antenna, ...device }) => ({ ...device, ...(antenna ? { antenna: `焊盘 ${antenna.pads.join('、')} 在天线一端（旋转 0° 时朝 +Y）` } : {}) }));

/** Audited entries first, and a learned entry never stands in for a part that is already audited. */
const withAuditedFirst = (audited, learned) => [...audited, ...learned.filter(device => !audited.some(entry => entry.supplierPart === device.supplierPart))];
// A fixed resistor or capacitor asked for as a device. A thermistor, a varistor, a light-dependent resistor and an
// adjustable one are devices the Agent learns from a datasheet like any other, so they are not caught.
const PASSIVE_NEED = /(?<![敏调])电阻|(?<![oO])resistor|电容|(?<![oOrR])capacitor/i;
// A question that asks the user for a datasheet names one and asks for it: "您可以提供一个可直接下载的
// STC8G1K08 数据手册 PDF 链接或本地路径吗？", "能把 XL6009 的手册发给我吗？". One that only speaks of what a
// datasheet requires is a question still.
const ASKING_FOR_DATASHEET = {
  test: question => /数据手册|手册|datasheet|PDF/i.test(question) && /提供|发给|发给我|发我|发个|发一份|上传|给我|链接|路径/.test(question),
};
// A question that speaks of the Agent's own workings. On 2026-12-18 a designer held to connections nobody had asked for
// asked the user whether pin names had to match "按字面", and listed which names did not.
const AGENT_TALK = /校验器|按字面|字面匹配|绑定|名称与.{0,12}不符|schema|JSON/;
// The lookbehind above guards the word where it stands. A photoresistor's need gives its light and dark resistance
// too ("亮电阻 8-20kΩ"), and that second "电阻" caught it: on 2026-12-17 the need was refused as a resistor five
// rounds long, and a light sensor board failed on it. So the kind is looked for anywhere in the need.
const SENSING_NEED = /光敏|热敏|压敏|气敏|湿敏|力敏|磁敏|可变电阻|变阻器|电位器|thermistor|varistor|\bLDR\b|photo ?resistor|photocell|\bNTC\b|\bPTC\b|potentiometer|rh[eo]ostat/i;
const isPassiveNeed = need => PASSIVE_NEED.test(need) && !SENSING_NEED.test(need);

// What the model may write for a passive. The series spellings are the Agent's own business: the fourth real run
// failed because they were listed here and the model copied "0603|X5R" into the package field.
const RESISTOR_PACKAGES = Object.keys(RESISTOR_SERIES).sort();
const CAPACITOR_PACKAGES = [...new Set(Object.keys(CAPACITOR_SERIES).map(key => key.split('|')[0]))].sort();
// 1210 is asked for in the family that spells its name out; no series above spells it.
const FAMILY_PACKAGES = ['1210'];
// On 2026-12-11 the user set the order of priorities for passives: meet the requirement first, the loading fee and
// the stock of extended parts last. So the model is shown the basic values to prefer, not held to them.
const PASSIVE_HINT = `电阻的 package 填 ${RESISTOR_PACKAGES.join(' 或 ')}，阻值从 0 Ω 到几 MΩ 都可以写（含采样电阻，如 0.3Ω、0.2Ω），电阻的功率 Agent 没有核对。电容的 package 填 ${[...CAPACITOR_PACKAGES, ...FAMILY_PACKAGES].join('、')}，需要更大的容值或耐压时用 1206、1210；不写介质和耐压，Agent 会按所在网络的电压替你选。容值和阻值须能写成 3 位以内有效数字的代码（如 10kΩ、4.7kΩ、100nF、1uF、10uF）。电容按它所接网络的最高电压的 ${CAPACITOR_VOLTAGE_MARGIN} 倍选耐压。Agent 到立创器件库里按阻值或容值、耐压、封装、介质选，基础库和扩展库都可以用，两种都有时用基础库。取值有自由度时（分压、上拉、去耦、滤波）优先用下表里的值；表外的值和更高的耐压也可以写，Agent 会到扩展库里找，找不到时 feedback 会说明；数据手册要求的值实在选不到时选最接近的并在 summary 里说明。电容各封装各耐压能选到的最大容值（2026-12-11 实测，X7R、X5R）：${describeFamily()}；更大的容值用贴片铝电解电容：package 填 electrolytic，容值写常见的值（10、22、47、100、220、470、1000 µF），Agent 到器件库里按容值和耐压选，耐压同样按所在网络的最高电压的 ${CAPACITOR_VOLTAGE_MARGIN} 倍选。它的 1 脚是正极，要接电位高的一端（电源的输入输出、电机驱动这类需要大容值的地方用它）。钽电容还不会选，需要时用陶瓷电容或铝电解电容。电位器、热敏电阻、光敏电阻这类不是固定的电阻电容，写成 need 让 Agent 到器件库里找。下表是实测基础库里有的值：${describeAvailable()}`;

const PART_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['supplierPart', 'kind', 'value', 'package', 'need', 'withoutGround'],
  properties: {
    supplierPart: { type: ['string', 'null'] }, kind: { type: ['string', 'null'] }, value: { type: ['string', 'null'] }, package: { type: ['string', 'null'] },
    // What the circuit needs when no available device is it: the Agent then looks for it and learns it.
    need: { type: ['string', 'null'] },
    // Why a connector carries no ground: its wires go to one load or source, or it is a jumper on the board.
    withoutGround: { type: ['string', 'null'] },
  },
};
// The two reasons a connector may have no ground on it.
const WITHOUT_GROUND = Object.freeze(['two-wire', 'onboard']);
const BINDINGS_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['functions', 'connections'],
  properties: {
    functions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['index', 'refs'], properties: { index: { type: 'integer' }, refs: { type: 'array', items: { type: 'string' } } } } },
    connections: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['index', 'from', 'to'], properties: { index: { type: 'integer' }, from: { type: 'string' }, to: { type: 'string' } } } },
  },
};
const CIRCUIT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['summary', 'questions', 'power', 'nets', 'components', 'bindings'],
  properties: {
    summary: { type: 'string' },
    questions: { type: 'array', items: { type: 'string' } },
    // adjustableV is [lowest, highest] for one output over a range: "5–24 V 可调" is one rail, not two.
    power: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['net', 'voltageV'], properties: { net: { type: 'string' }, voltageV: { type: 'number' }, adjustableV: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } } } },
    nets: { type: 'array', items: { type: 'string' } },
    components: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ref', 'part', 'connections'], properties: {
      ref: { type: 'string' }, part: PART_SCHEMA,
      connections: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['pin', 'net'], properties: { pin: { type: 'string' }, net: { type: ['string', 'null'] } } } },
    } } },
    bindings: BINDINGS_SCHEMA,
  },
};
const BOUNDS_SCHEMA = { type: 'object', additionalProperties: false, required: ['left', 'right', 'bottom', 'top'], properties: { left: { type: 'number' }, right: { type: 'number' }, bottom: { type: 'number' }, top: { type: 'number' } } };
// What has to sit next to what, as the model asks for it on top of what the Agent reads from the circuit.
const SPACING_SCHEMA = { type: 'array', items: { type: 'object', additionalProperties: false, required: ['refs', 'relation', 'reason'], properties: {
  refs: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 },
  relation: { type: 'string', enum: ['near', 'apart'] },
  reason: { type: 'string' },
} } };
const LAYOUT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['outline', 'keepouts', 'placements'],
  properties: {
    outline: BOUNDS_SCHEMA,
    keepouts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'left', 'right', 'bottom', 'top'], properties: { name: { type: 'string' }, left: { type: 'number' }, right: { type: 'number' }, bottom: { type: 'number' }, top: { type: 'number' } } } },
    placements: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ref', 'x', 'y', 'rotation'], properties: { ref: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, rotation: { type: 'integer' } } } },
    spacing: SPACING_SCHEMA,
  },
};

const CIRCUIT_INSTRUCTIONS = [
  '你是 wish2pcb 的硬件设计者。根据用户需求，用“可用器件”和两脚无源器件（电阻、电容）设计完整电路，只输出 JSON：',
  '- questions：需求要的是一路电源输出（稳压、降压、升压、电源板）却没有说输出电压时，必须在这里问用户，不能自己选一个，即使可用器件里只有一种稳压器；需求说输入是宽电压或者一个电压范围，却没有说最高到多少时，也必须问用户最高输入电压是多少：它决定输入电容和续流二极管的耐压，按自己假定的标称电压选型，做出来的板子进不了用户想要的范围。缺少别的无法自行决定的关键信息时也一样。点名的要求做不到时也要问用户，但顺序是先找再问：需求点名了器件的型号、种类或封装，而可用器件里没有它时，先把它写进 part.need（型号写确切），Agent 会到器件库里找并读数据手册学会它；只有 Agent 回报找不到或学不了时，或者它满足不了别的指标（例如 SOT-23-5 封装的线性稳压器做不到 3 A），才问用户能不能换，在问题里写清冲突在哪里、可以换成什么，由用户决定；不能自己换成别的器件。可用器件只是 Agent 已经认识的器件，不等于器件库。不要向用户要数据手册、器件资料或器件库里的符号，这些 Agent 自己取。接口或总线接到哪几个引脚（如 I2C 的 SDA、SCL 用哪两个 GPIO）由你决定，不要问用户。提问只问用户才能回答的需求问题，用用户看得懂的话写，不提校验器、绑定、引脚名匹配这些 Agent 内部的事。提问时其余字段可以留空。除此之外都自己决定并在 summary 里说明，例如器件自身的供电电压（由器件的供电范围决定）、限流电阻、上拉和去耦、需求指定的连接用哪一个 GPIO；这时 questions 为 []。',
  '- summary：设计说明，用中文写（用户的需求是中文时；一次真实运行用英文写了说明）。写清实现了什么，以及你替用户做了哪些选择（每条电源轨的电压和理由、需求指定的连接选了哪个引脚）。',
  '- power：每条电源轨的网络名和电压。nets：全部网络名；公共地统一叫 GND。用户说了输入或输出电压时，power 里必须有这个电压的电源轨。输出电压可调时写一条电源轨：voltageV 是标称电压，adjustableV 是 [最低, 最高]，反馈网络上要有可调的器件（电位器）；同一个网络只写一条电源轨，不要为同一个输出写两条。电容的耐压按电源轨的最高电压选。用户说了输出电流时，每一路输出电压的电源轨上必须有额定输出电流（可用器件里的 outputCurrentMA）不小于它的器件；可用器件里没有这样的器件，就用 need 写明需要什么（带上电流），Agent 学会之后会核对。',
  '- components：每个器件一条。part：库内器件填 supplierPart；电阻/电容填 kind（resistor 或 capacitor）、value（如 10kΩ、100nF）、package（只填封装尺寸，如 0603、0805）；2.54 mm 的单排直插排针填 kind 为 pin_header、value 为 1x6P 这样的规格（针数 1 到 40；库里实测有 1 到 20 针和 22、24、25、26、30、40 针，拿不准就分成两个排针）、package 填 2.54mm，它的引脚编号是 1 到针数，Agent 会到器件库里按规格选，不要把它写成 need（排母、双排、弯针和别的间距仍写 need）；以上都用不到时其余字段填 null。连接器上没有 GND 时按规则 11 填 withoutGround。',
  '- 可用器件里没有你需要的器件时：这个器件的 part 里 supplierPart、kind、value、package 都填 null，need 写清要什么（类型、关键参数、封装，如“单节锂电池充电 IC，4.2 V，SOP-8”），它的 connections 先写 []。Agent 会到器件库里找、读数据手册学会它，下一轮可用器件里就有它的真实引脚，你再补全它的连接。几个器件是同一种时写完全相同的 need（Agent 只到库里找一次），不要给每一个各写一种说法：一块 8 位显示模块上同一种数码管被写了五种说法，找五次用了十几分钟。找不到时，反馈会列出考虑过的候选，请换一种用可用器件能实现的方案。',
  '- connections：该器件的每一个引脚必须且只能出现一次；pin 为引脚编号，net 为网络名，不用的引脚 net 填 null。一个符号有几个单元的器件（双比较器、双运放、一个封装里的几个门），Agent 只放得下第一个单元：其余单元的引脚 net 填 null。两个单元都要用的电路，换成两颗只有一个单元的器件（可用器件里没有就写 need）。',
  '- bindings：把需求逐条对应到电路。requirement.functions 的第 i 项对应 bindings.functions 里的 {index:i, refs:[实现这个功能的器件位号]}；requirement.connections 的第 i 项对应 {index:i, from:"位号.引脚号", to:"位号.引脚号"}，两端必须接在同一个网络上。需求没有 connections 时 bindings.connections 为 []。',
  '校验器会逐条检查下面的规则，错误会反馈给你：',
  '1. 每个器件的引脚编号必须与可用器件里列出的引脚完全一致，不能多也不能少。',
  '2. kind=nc 的引脚 net 必须为 null；标注 mustConnect 的引脚和 kind=battery 的引脚不能为 null。电阻、电容和别的两脚器件（连接器除外）两只引脚都要接到网络上，不用的器件不要放。',
  '3. kind=power 的引脚必须接在 power 里声明过电压的电源轨上，且电压在该器件的 supplyV 范围内（supplyV 也可能是器件自身压降，只对 power 引脚校验）。',
  '4. 所有 kind=ground 的引脚接同一个地网络。kind=battery 的引脚是电池保护 IC 上接电芯负极的脚，它不接这个地网络：电芯的负极接它，板子的地接同一器件上 kind=ground 的引脚（芯片对外的负极）；两者接在同一个网络上，芯片内部的保护就被旁路了。电芯负极所在的网络上要有电池座或电池连接器的负极引脚（这个连接器不需要 GND），电池座和充电器、负载都接在保护芯片的两端。',
  '5. 每个网络至少连接两个引脚。',
  '6. 按各器件 facts 里的数据手册要求补齐外围电路（去耦、上拉、复位或使能电路、连接器的 CC 电阻等），外围器件也要满足数据手册给的参数（电感量、电阻功率、电容的容量和耐压、晶振频率）：可用器件里没有满足的，写成 need 让 Agent 到器件库里找，不要用不满足的器件代替；Agent 回报找不到时，在 summary 里写明差距。照明用的灯（台灯、拍拍灯、照明灯）要 1 W 以上的灯珠、灯带或灯丝，同样写成 need 去找；指示灯（0603、0805 的 LED）不能当灯。指示灯要和驱动它的引脚串联，不能并联：开漏输出的引脚（数据手册要点或引脚名称里写着开漏、拉低，或带 #、_N 这类后缀），电源经限流电阻、LED 接到这个引脚，引脚拉低时点亮；推挽输出的引脚，引脚经限流电阻接 LED 的阳极，阴极接地。LED 的一端和输出引脚在同一个网络上、另一端接电源或地，就是并联，引脚驱动时 LED 被短路，校验器会拒绝。',
  '7. 实现用户要求的全部功能和接线，即 requirement.lines 逐条列出的内容（包括用户在对话里补充的）；需求没提的接口不要凭空添加。',
  '8. 每条功能和接线要求都必须绑定，而且绑定要成立：需求点名了器件的，绑定器件的名称、描述或数据手册要点里要含有这个名字；接线两端的引脚名要与需求一致（忽略大小写、空格和连字符；需求写 GPIO 时，引脚名以 GPIO 开头的引脚都算）。',
  '9. 需求写了输出电流时，每一路输出电压的电源轨上恰好有一个器件给它供电，它的额定输出电流（outputCurrentMA）不小于这个数，而且它要用输出引脚接到这条电源轨上：直接接，或者只经过电感、二极管。供电、使能、反馈这类引脚接在电源轨上不算；两个稳压器的输出接在同一条电源轨上不算。这个数只认可用器件里列出的，数据手册里查不到的器件不算；把输入电源直接引出来当输出、又没有可核对的额定电流时，这条核对过不了。需求点名了稳压器的型号、种类或封装时，给输出电源轨供电的必须就是点名的这种器件；另放一个不起作用的器件来凑名称没有用。',
  '10. 板子的功能是供电时，每一路输出电压的电源轨上要有连接器把电引出来；用户说的输入电压不是 5 V 时，输入电源轨上也要有接线端子或排针把它接进来。USB 和 Type-C 口按标准只出、只进 5 V，别的电压不算。',
  '11. 连接器把信号接到板外时（I²C、SPI、UART、数据线、音频、按键这类信号），同一个连接器上要有 GND，板外的器件才有电位参考。连接器上没有 GND 的只有两种情况，在 part.withoutGround 里写明是哪一种："two-wire"（它的线接的是同一个负载或电源，如电池、喇叭、电机、灯珠）或 "onboard"（接板上的东西，如跳线帽、拨码开关、测试点）；其余器件 withoutGround 填 null。',
  '12. 需求是开发板或最小系统时，单片机的引脚要引到排针上，下载和调试口要引出来，数据手册要求的晶振写成 need 让 Agent 去找；只引出电源和调试口、别的引脚都接不出去的板子不算开发板。',
  '13. 可用器件里带 feedback 的器件，输出电压由接到它那个引脚上的分压决定：输出电压 = referenceV ×（1 + 输出到该引脚的电阻 ÷ 该引脚到地的电阻）。Agent 按电阻值核算，和这条电源轨在 power 里声明的电压相差 10% 以上就打回；用电位器调输出时不核算。',
  '无源器件的封装和取值写法见 input.passives。如果 input 里有 previous，那是你上一版的设计；feedback 是它没有通过的校验错误或 EDA 运行错误。请在 previous 的基础上逐条修正，输出完整的新设计。只输出 JSON。',
].join('\n');

const LAYOUT_INSTRUCTIONS = [
  '你是 wish2pcb 的 PCB 布局者。根据器件封装数据放置全部器件并给出板框，只输出 JSON（单位 mil，x 向右、y 向上）：',
  '- outline：矩形板框 {left,right,bottom,top}。',
  '- keepouts：禁止铺铜、走线和放器件的区域，含 name；有天线要求时必须定义一个 name 为 antenna 的区域。',
  '- placements：每个器件一条 {ref,x,y,rotation}，x、y 是器件锚点；rotation 只能是 0、90、180、270，焊盘多于两个的器件只能用 0 或 180。',
  '- 先按电路关系摆，再画板框：把 input.proximity 里要挨着的器件看成一组，先放芯片、模组，再把它旁边的去耦电容、电阻、电感、晶振贴着放；要分开的器件分放到板子的两边；接插件靠板边。最后按摆好的范围画板框，四周留出余量。',
  '- spacing：只写 input.proximity 里没有、而且真有必要的（怕热、怕干扰），最多几条，每条 {refs:[位号1,位号2], relation, reason}：relation 是 "near"（两者最近的焊盘相距不超过 300 mil）或 "apart"（至少相隔 400 mil），reason 写为什么。input.proximity 里已有的不要再写一遍：写了就是另一条要核对的关系，例如把“这个器件旁边有一只去耦电容”变成“每一只电容都要挨着它”。Agent 只认得内置器件里哪些是温度传感器、哪些发热；运行时学会的器件由你判断，怕热的（数据手册要点里写着温湿度、温度传感、麦克风这类）和稳压器、充电器、模组之间写 apart。写了的每一条都会核对，写之前先确认你的布局满足它。没有要补充的写 []。',
  '几何校验器会用真实封装焊盘检查下面的规则，错误会反馈给你：',
  `1. 不同器件的焊盘之间至少留 ${LAYOUT_CLEARANCE_MIL} mil。2. 所有焊盘在板框内，距板边至少 ${EDGE_MARGIN_MIL} mil。3. 器件焊盘不得落入 keepout。`,
  `4. 有天线要求的器件：天线端焊盘必须朝向板框的上边或下边，该侧定义 name 为 antenna 的 keepout（高度至少 ${ANTENNA_KEEPOUT_MIN_MIL} mil、宽度覆盖天线焊盘），天线焊盘本身不得落入 keepout。`,
  `5. input.proximity 里的每一条都会核对，你写的 spacing 也一样：去耦电容离它供电的器件、只接到一个器件的电容电阻电感晶振离那个器件不超过 ${NEAR_MIL} mil；温度、湿度传感器离稳压器、充电器、模组至少 ${APART_MIL} mil。两脚器件离它的器件不到 ${GATHER_LIMIT_FACTOR * NEAR_MIL} mil 时，Agent 会把它挪到器件旁最近的空位；更远的反馈给你，请你自己挪。放不下时加大板框。接插件靠板边。引脚多、接插件多的板子（单片机开发板这类）把板框留大，接插件之间、接插件和芯片之间留出几百 mil：布线器在摆得松的板子上快得多，摆得挤时一块板要布一个小时还布不完。`,
  '封装数据给出旋转 0° 时焊盘相对器件锚点的范围：halfX、halfY 是焊盘离锚点的最大距离。如果 input 里有 previous，那是你上一版的布局；feedback 是它没有通过的校验错误，或 EDA 在摆放、板框、布线、PCB DRC 阶段报出的错误（违规位置和间距单位是 mil）。请修正后输出完整的新布局。只输出 JSON。',
].join('\n');

// A revision is designed against the board the Agent delivered last. The model changes that design and says up
// front which components and nets it is going to touch, so the Agent can hold it to its own word.
const CHANGES_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['refs', 'nets'],
  properties: { refs: { type: 'array', items: { type: 'string' } }, nets: { type: 'array', items: { type: 'string' } } },
};
const REVISION_CIRCUIT_SCHEMA = {
  ...CIRCUIT_SCHEMA,
  required: [...CIRCUIT_SCHEMA.required, 'changes'],
  properties: { ...CIRCUIT_SCHEMA.properties, changes: CHANGES_SCHEMA },
};
const REVISION_CIRCUIT_INSTRUCTIONS = `${CIRCUIT_INSTRUCTIONS}\n这是一次改版。input.revision.request 是用户对上一版设计的修改要求，input.revision.previousRequirement 是上一版的需求，requirement 是修改后要满足的需求。请在 previous（上一版设计）的基础上修改：只改动与修改要求有关的器件和网络，其余器件的位号、所用器件和引脚连接都保持不变，网络名不要改，新器件接着上一版的位号往下编。另外输出 changes：refs 是这次允许新增、删除或改动连接的器件位号，nets 是这次允许新增、删除或改动的网络名；不在 changes 里的器件和网络必须与上一版完全相同，否则校验器会拒绝。`;
const REVISION_LAYOUT_INSTRUCTIONS = `${LAYOUT_INSTRUCTIONS}\n这是一次改版。input.revision.request 是用户对上一版设计的修改要求。没变的器件留在上一版的位置（见 input.previous），只需要为新器件找位置；只有修改要求确实需要时才移动别的器件或调整板框和净空区，上一版里没有满足的 proximity 关系除外，feedback 会逐条指出。`;

/** A passive as the model wrote it, normalised for the library selection rules. */
function passiveSpec(part, ref, errors) {
  const ohms = part.kind === 'resistor' ? parseOhms(part.value) : null;
  const farads = part.kind === 'capacitor' ? parseFarads(part.value) : null;
  const pF = farads === null ? null : Math.round(farads * 1e12);
  if ((part.kind === 'resistor' && ohms === null) || (part.kind === 'capacitor' && (pF === null || Math.abs(farads * 1e12 - pF) > 1e-6))) {
    errors.push(`${ref}: 无法识别的${part.kind === 'resistor' ? '阻值' : '容值'} ${part.value}；请写成 10kΩ、4.7kΩ、100nF、1uF 这样的形式。`);
    return null;
  }
  // The package is its size code. A dielectric written next to it ("0603 X5R", "0603|X7R") is honoured as the
  // dielectric, because the model does write it that way however the prompt puts it.
  const packageText = String(part.package ?? '').trim();
  // An aluminium electrolytic capacitor has no size code to give: the package says the kind, and pin 1 is its positive one.
  if (part.kind === 'capacitor' && ELECTROLYTIC.test(packageText)) return { kind: 'capacitor', pF, package: 'electrolytic', polarised: true };
  const match = packageText ? /^[A-Z]?(\d{4,5})\b\s*(?:[|,;/]?\s*(X\d[A-Z]|Y\d[A-Z]|C0G|NP0)\b)?/i.exec(packageText) : null;
  if (packageText && !match) {
    errors.push(`${ref}: 无法识别的封装“${packageText}”；package 只填封装尺寸，如 ${(part.kind === 'resistor' ? RESISTOR_PACKAGES : CAPACITOR_PACKAGES).join(' 或 ')}。`);
    return null;
  }
  return { kind: part.kind, ohms, pF, package: match?.[1] ?? '0603', ...(part.kind === 'capacitor' && match?.[2] ? { dielectric: match[2].toUpperCase() } : {}) };
}
const describePassive = spec => `${spec.package}${spec.dielectric ? ` ${spec.dielectric}` : ''} ${spec.kind === 'resistor' ? `${spec.ohms} Ω` : spec.pF >= 1e6 ? `${spec.pF / 1e6} µF` : spec.pF >= 1e3 ? `${spec.pF / 1e3} nF` : `${spec.pF} pF`}${spec.minVoltageV ? `（耐压 ≥ ${spec.minVoltageV} V）` : ''}`;

/**
 * The editor keeps every net name in upper case: a wire asked for as nRESET comes back as NRESET, and the pin
 * reads back on NRESET. The design says its net names that way from the start, so what is written, expected and
 * read back is one spelling. Returns what the model has to be told: names that were different only in case.
 */
function normaliseNetNames(circuit) {
  if (!circuit || typeof circuit !== 'object') return [];
  const before = new Set((Array.isArray(circuit.nets) ? circuit.nets : []).filter(name => typeof name === 'string'));
  const upper = name => (typeof name === 'string' ? name.toUpperCase() : name);
  if (Array.isArray(circuit.nets)) circuit.nets = circuit.nets.map(upper);
  for (const rail of Array.isArray(circuit.power) ? circuit.power : []) if (rail && typeof rail === 'object') rail.net = upper(rail.net);
  for (const component of Array.isArray(circuit.components) ? circuit.components : []) {
    for (const connection of Array.isArray(component?.connections) ? component.connections : []) if (connection && typeof connection === 'object') connection.net = upper(connection.net);
  }
  return [...new Set(circuit.nets ?? [])].flatMap(net => {
    const spellings = [...before].filter(name => name.toUpperCase() === net);
    return spellings.length > 1 ? [`网络 ${spellings.join('、')} 只差大小写，编辑器把它们当成同一个网络；请换成不同的名字。`] : [];
  });
}

/** How far the voltage a feedback divider gives may differ from the one its rail is declared at. The resistors come from a coarse series, so a sound divider lands a few per cent off; the dividers seen wrong were 40 per cent off and more. */
const DIVIDER_TOLERANCE = 0.1;

/**
 * The regulators whose feedback divider does not give the voltage their rail is declared at. A part is judged when
 * its knowledge says a pin is held at a reference voltage and the output is the usual VREF x (1 + Rtop / Rbottom).
 * Each leg is followed from the pin through resistors joined at nets nothing else sits on, so two resistors in series
 * are one leg. Anything else on the way, a potentiometer above all, and nothing is claimed: only a plain divider is
 * judged. The reference voltage is never looked up by part number: it is what the datasheet of that part says.
 */
function dividerErrors(components, passives, devices, power, groundNets) {
  const errors = [];
  const isResistor = component => passives.get(component?.ref)?.kind === 'resistor';
  const netsOf = component => new Map((Array.isArray(component?.connections) ? component.connections : []).map(wire => [String(wire?.pin ?? ''), wire?.net ?? null]));
  const othersOn = (net, skip) => components.filter(component => !skip.has(component.ref) && [...netsOf(component).values()].includes(net));
  const joined = legs => 1 / legs.reduce((sum, leg) => sum + 1 / leg.ohms, 0);
  const format = ohms => ohms >= 1000 ? `${Number((ohms / 1000).toFixed(2))} kΩ` : `${ohms} Ω`;
  for (const regulator of components) {
    const feedback = devices.get(regulator?.part?.supplierPart)?.feedback;
    if (!feedback?.byDivider) continue;
    const start = netsOf(regulator).get(String(feedback.pin));
    if (start == null) continue;
    // What sits on the feedback net. A capacitor there is a feed-forward capacitor; any other device makes the
    // divider something this rule does not know, a potentiometer above all.
    const around = othersOn(start, new Set([regulator.ref]));
    if (around.some(component => !passives.has(component.ref))) continue;
    const legs = [];
    for (const first of around.filter(isResistor)) {
      const used = new Set([first.ref]);
      let ohms = passives.get(first.ref).ohms;
      let net = [...netsOf(first).values()].find(name => name && name !== start) ?? null;
      // A leg goes on through a resistor where the net in between has nothing else on it.
      while (net != null && !power.has(net) && !groundNets.has(net)) {
        const here = othersOn(net, used);
        const next = here.filter(component => isResistor(component) && !used.has(component));
        if (here.length !== 1 || next.length !== 1) break;
        used.add(next[0].ref);
        ohms += passives.get(next[0].ref).ohms;
        net = [...netsOf(next[0]).values()].find(name => name && name !== net) ?? null;
      }
      legs.push({ ohms, net });
    }
    const tops = legs.filter(leg => power.has(leg.net));
    const bottoms = legs.filter(leg => groundNets.has(leg.net));
    if (!tops.length || !bottoms.length || tops.length + bottoms.length !== legs.length || new Set(tops.map(leg => leg.net)).size !== 1 || legs.some(leg => !(leg.ohms > 0))) continue;
    const [top, bottom] = [joined(tops), joined(bottoms)];
    const computed = feedback.referenceV * (1 + top / bottom);
    const declared = power.get(tops[0].net);
    if (Math.abs(computed - declared) <= DIVIDER_TOLERANCE * declared) continue;
    const name = devices.get(regulator.part.supplierPart).pins.find(pin => String(pin.number) === String(feedback.pin))?.name ?? feedback.pin;
    errors.push(`${regulator.ref}: 按反馈分压算，${tops[0].net} 是 ${computed.toFixed(2)} V，不是 power 里声明的 ${declared} V（引脚 ${feedback.pin}（${name}）的基准电压 ${feedback.referenceV} V，输出到它的电阻 ${format(top)}，它到地的电阻 ${format(bottom)}；输出电压 = 基准电压 ×（1 + 上 ÷ 下））。请核对分压电阻。`);
  }
  return errors;
}

/** Everything a deterministic check can demand from a model-designed circuit, using the device knowledge. */
function validateCircuit(circuit, catalog) {
  const errors = [];
  const devices = new Map(catalog.map(device => [device.supplierPart, device]));
  const power = new Map((circuit.power ?? []).map(rail => [rail.net, rail.voltageV]));
  // What a rail can rise to: its voltage, or the top of its adjustable range.
  const highest = new Map((circuit.power ?? []).map(rail => [rail.net, Math.max(rail.voltageV, ...(Array.isArray(rail.adjustableV) ? rail.adjustableV.filter(Number.isFinite) : []))]));
  const nets = new Set(circuit.nets ?? []);
  const components = Array.isArray(circuit.components) ? circuit.components : [];
  if (!components.length) errors.push('components 不能为空。');
  const refs = new Set();
  const netPins = new Map();
  const grounds = [];
  // The ground pins of connectors, judged once the nets a cell is on are known.
  const connectorGrounds = [];
  // The negative terminal of a cell on a chip that switches it: [ref, pin, name, net].
  const cells = [];
  const passives = new Map();
  // Pin headers written to a size, as the model wrote them; the Agent chooses them in the library.
  const headers = new Map();
  // Devices the catalog does not have, as the model described them. Nothing is checked on them yet.
  const missing = [];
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
        else if ((info.mustConnect || info.kind === 'battery') && net == null) errors.push(`${label}: 引脚 ${pin}（${info.name}）不能悬空，必须接到一个网络。`);
        else if (info.kind === 'power' && net != null) {
          if (!power.has(net)) errors.push(`${label}: 电源引脚 ${pin}（${info.name}）所在网络 ${net} 没有在 power 里声明电压。`);
          else if (device.supplyV && !(power.get(net) >= device.supplyV.min && highest.get(net) <= device.supplyV.max)) {
            errors.push(`${label}: 引脚 ${pin}（${info.name}）接在 ${power.get(net)} V 的 ${net}${highest.get(net) > power.get(net) ? `（可调到 ${highest.get(net)} V）` : ''} 上，超出该器件的供电范围 ${device.supplyV.min}–${device.supplyV.max} V。`);
          }
        }
        if (net != null && info.kind === 'ground') (device.category === 'connector' ? connectorGrounds : grounds).push([component.ref, net]);
        if (net != null && info.kind === 'battery') cells.push([component.ref, pin, info.name, net]);
      }
    } else if (part.kind === 'resistor' || part.kind === 'capacitor') {
      expected = new Map([['1', {}], ['2', {}]]);
      const spec = passiveSpec(part, label, errors);
      if (spec) passives.set(component.ref, spec);
    } else if (part.kind === 'pin_header') {
      // A pin header written to its size: pins 1 to n, each declared once, and the Agent chooses the part in the library.
      expected = new Map();
      const spec = headerSpec(part, label, errors);
      if (spec) {
        expected = new Map(Array.from({ length: spec.pins }, (_value, index) => [String(index + 1), {}]));
        for (let pin = 1; pin <= spec.pins; pin += 1) if (!pins.has(String(pin))) errors.push(`${label}: 缺少引脚 ${pin} 的连接声明。`);
        headers.set(component.ref, spec);
      }
    } else if (typeof part.need === 'string' && part.need.trim()) {
      missing.push({ ref: component.ref, need: part.need.trim() });
      expected = new Map();
    } else {
      errors.push(`${label}: part 必须给出库内器件的 supplierPart，或 kind 为 resistor/capacitor 的无源器件，或 kind 为 pin_header 的 2.54 mm 单排排针；库里没有的器件用 need 写明需要什么。`);
      expected = new Map();
    }
    for (const [pin, net] of pins) {
      if (expected.size && !expected.has(pin)) errors.push(`${label}: 引脚 ${pin} 不存在；可用引脚为 ${[...expected.keys()].join('、')}。`);
      if (net != null) {
        if (!nets.has(net)) errors.push(`${label}: 引脚 ${pin} 引用了没有在 nets 里声明的网络 ${net}。`);
        if (!netPins.has(net)) netPins.set(net, []);
        netPins.get(net).push(`${component.ref}.${pin}`);
      }
    }
    // A two-terminal part that is not a connector does nothing with a pin declared on no net: two status LEDs were
    // delivered that way on 2026-12-18, hung by their anode on the pin that was to light them. A pin left out of the
    // connections is said by the line about the missing declaration.
    if ((['resistor', 'capacitor'].includes(part.kind) || (part.supplierPart && expected.size === 2 && devices.get(part.supplierPart)?.category !== 'connector'))
      && [...expected.keys()].some(pin => pins.has(pin) && pins.get(pin) == null && expected.get(pin)?.kind !== 'nc')) {
      errors.push(`${label}: 两脚器件有引脚没有接（${[...expected.keys()].filter(pin => pins.has(pin) && pins.get(pin) == null && expected.get(pin)?.kind !== 'nc').join('、')}）：两脚器件的两只引脚都要接到网络上，不用的器件请删掉。`);
    }
  });
  for (const net of nets) {
    const on = netPins.get(net) ?? [];
    if (on.length < 2) errors.push(`网络 ${net} 只连接了 ${on.length} 个引脚${on.length ? `（${on.join('、')}）` : ''}；每个网络至少要有两个引脚。`);
  }
  // The nets the negative terminal of a cell is on.
  const cellNets = new Set(cells.map(([, , , net]) => net));
  // A connector's pin that is a ground is the cell's negative terminal when it sits on a cell net: a battery holder or
  // a battery socket, whose "−" is not the ground of the board. On 2026-12-18 that pin made the cell's net a second
  // ground, and the rules sent the designer from a sound circuit to one without protection.
  grounds.push(...connectorGrounds.filter(([, net]) => !cellNets.has(net)));
  if (new Set(grounds.map(([, net]) => net)).size > 1) errors.push(`接地引脚没有接同一个地网络：${grounds.map(([ref, net]) => `${ref}→${net}`).join('，')}。`);
  // A connector that takes signals off the board has to take ground along: two sensor modules of 2026-12-11 got their
  // I²C on a two-pin plug with no ground in it, and the board read back as designed. Only the designer knows what a
  // connector leads to, so one without ground has to say why it needs none. Before any grounding device is known the
  // ground is the net the instructions call GND.
  const groundNets = grounds.length ? new Set(grounds.map(([, net]) => net)) : new Set(['GND']);
  // A cell's negative terminal reaches the ground of the board only through the switch inside a protection chip. Put
  // on the ground net itself, the switch is bypassed and the cell is unprotected: two charger modules were delivered
  // that way on 2026-12-17, because the chip's pin named GND was taken for the ground of the board.
  const bypassed = new Map();
  for (const [ref, pin, name, net] of cells) {
    if (!groundNets.has(net)) continue;
    const part = components.find(component => component.ref === ref)?.part;
    const pack = (devices.get(part?.supplierPart)?.pins ?? []).filter(info => info.kind === 'ground').map(info => `${info.number}（${info.name}）`).join('、');
    const entry = bypassed.get(ref) ?? { net, pins: [], pack };
    entry.pins.push(`${pin}（${name}）`);
    bypassed.set(ref, entry);
  }
  for (const [ref, { net, pins, pack }] of bypassed) errors.push(`${ref}: 引脚 ${pins.join('、')}接的是电芯的负极，经芯片内部的保护管才连到地；现在它接在板子的地 ${net} 上，保护被旁路了。电芯的负极接这几个引脚${pack ? `，板子的地接引脚 ${pack}` : '，板子的地不要接到它上面'}。`);
  // The cell has to reach those pins. A board of 2026-12-18 had the chip wired right and nothing on the cell's net but
  // the chip itself: the holder's negative terminal sat on the ground of the board, and the chip protected nothing.
  for (const net of cellNets) {
    if (components.some(component => devices.get(component.part?.supplierPart)?.category === 'connector' && (Array.isArray(component.connections) ? component.connections : []).some(connection => connection?.net === net))) continue;
    errors.push(`网络 ${net} 上只有保护芯片自己的引脚和无源器件，电芯的负极没有接上来：把电池座或电池连接器的负极接到这个网络（它的另一个引脚接电芯正极），保护才起作用。`);
  }
  // An indicator LED is wired in series with the pin that lights it. In parallel the pin shorts it: by 2026-12-18 nine
  // delivered boards had a charger's status pin, which pulls low, on the anode of an LED whose cathode was grounded,
  // so the light went out while charging. Only an LED whose pins are named A and K, or + and −, is recognised: a blue
  // LED of that day, named + and −, escaped the first version.
  const wiresOf = new Map(components.map(component => [component, new Map((Array.isArray(component?.connections) ? component.connections : []).map(wire => [String(wire?.pin ?? ''), wire?.net ?? null]))]));
  for (const led of components) {
    const device = devices.get(led?.part?.supplierPart);
    // LEDs are named A and K, or + and −, in what the Agent has learned.
    const anode = device?.category === 'load' ? device.pins?.find(pin => /^(a|anode|\+)$/i.test(String(pin.name).trim())) : null;
    const cathode = anode && device.pins.length === 2 ? device.pins.find(pin => /^(k|cath(ode)?|[-−–])$/i.test(String(pin.name).trim())) : null;
    if (!cathode) continue;
    const [anodeNet, cathodeNet] = [anode, cathode].map(pin => wiresOf.get(led).get(String(pin.number)));
    for (const [own, other, side] of [[anodeNet, cathodeNet, '阳极'], [cathodeNet, anodeNet, '阴极']]) {
      if (own == null || other == null || !(groundNets.has(other) || power.has(other))) continue;
      const drivers = components.filter(component => component !== led).flatMap(component => (devices.get(component?.part?.supplierPart)?.pins ?? [])
        .filter(info => info.kind === 'output' && wiresOf.get(component).get(String(info.number)) === own).map(info => `${component.ref} 的输出引脚 ${info.number}（${info.name}）`));
      if (drivers.length) errors.push(`${led.ref}: LED 和 ${drivers.join('、')}并联：它的${side}和这个引脚在同一个网络 ${own} 上，另一端接在 ${other} 上，引脚驱动这个网络时 LED 被短路。指示灯要和引脚串联：开漏输出的引脚，电源经限流电阻、LED 接到这个引脚（引脚拉低时点亮）；推挽输出的引脚，引脚经限流电阻接 LED 的阳极，阴极接地。`);
    }
  }
  errors.push(...dividerErrors(components, passives, devices, power, groundNets));
  components.forEach((component, index) => {
    const label = component?.ref ?? `components[${index}]`;
    const part = component?.part ?? {};
    if (part.withoutGround != null && !WITHOUT_GROUND.includes(part.withoutGround)) errors.push(`${label}: withoutGround 只能是 ${WITHOUT_GROUND.map(reason => `"${reason}"`).join(' 或 ')}。`);
    if (devices.get(part.supplierPart)?.category !== 'connector') return;
    const nets = new Set((Array.isArray(component.connections) ? component.connections : []).map(connection => connection?.net).filter(net => net != null));
    // The cell's own connector has no ground by nature: its second pin is the cell's negative terminal.
    if ([...nets].some(net => cellNets.has(net))) return;
    if (nets.size && ![...nets].some(net => groundNets.has(net)) && !WITHOUT_GROUND.includes(part.withoutGround)) {
      errors.push(`${label}: 连接器上没有 GND。把信号引到板外的连接器（I²C、SPI、UART、数据线、音频、按键这类）要有 GND，板外的器件才有电位参考：把 GND 接到它的一个引脚上，针数不够就换针数多的连接器。只有它的线接同一个负载或电源（电池、喇叭、电机、灯珠）时，或者接的是板上的跳线时，才可以没有 GND，这时 part.withoutGround 写 "two-wire" 或 "onboard"。`);
    }
  });
  const railNets = new Map();
  for (const rail of circuit.power ?? []) {
    if (!nets.has(rail.net)) errors.push(`power 里的电源轨 ${rail.net} 没有出现在 nets 中。`);
    else if (!(Number.isFinite(rail.voltageV) && rail.voltageV >= 0 && rail.voltageV < 1000)) errors.push(`电源轨 ${rail.net} 的电压无效。`);
    // One rail per net. An output over a range is one rail with adjustableV: a real run of a boost module wrote its
    // output net twice, once at each end of the range, and the design could not be compiled at all.
    if (railNets.has(rail.net)) errors.push(`电源轨 ${rail.net} 在 power 里写了两次（${railNets.get(rail.net)} V 和 ${rail.voltageV} V）；同一个网络只能有一条电源轨，电压可调的输出写一条，用 adjustableV: [最低, 最高] 表示范围。`);
    else if (Number.isFinite(rail.voltageV)) railNets.set(rail.net, rail.voltageV);
    if (rail.adjustableV !== undefined && !(Array.isArray(rail.adjustableV) && rail.adjustableV.length === 2 && rail.adjustableV.every(Number.isFinite) && rail.adjustableV[0] <= rail.voltageV && rail.voltageV <= rail.adjustableV[1])) {
      errors.push(`电源轨 ${rail.net} 的 adjustableV 要写成 [最低, 最高]（单位 V），标称电压 voltageV 在两者之间。`);
    }
  }
  return { errors, passives, headers, missing };
}

const overlaps = (pad, box) => pad.x + pad.halfW > box.left && pad.x - pad.halfW < box.right && pad.y + pad.halfH > box.bottom && pad.y - pad.halfH < box.top;

/**
 * What has to sit next to what, and what has to keep away, read from the circuit the model designed. The model is
 * told these before it places a part, and what it placed is checked against them afterwards:
 *  - a capacitor from a power rail to ground belongs next to what the rail feeds through a power pin or an output
 *    pin (a regulator's output counts); where a rail has as many such capacitors as devices it feeds, each device
 *    is given one;
 *  - a two-terminal part that reaches a device through a net no other device is on belongs next to that device: a
 *    crystal, an inductor, a feedback or a timer resistor, a bootstrap capacitor;
 *  - a temperature or humidity sensor keeps away from what heats up.
 * Each is { refs, relation, distance, reason }; near holds while the first of refs is within the distance of any
 * of the others, apart while the two are at least the distance apart.
 */
function proximityOf(circuit, catalog, passives = new Map()) {
  const devices = new Map(catalog.map(device => [device.supplierPart, device]));
  const parts = new Map((circuit.components ?? []).map(component => {
    const device = devices.get(component.part?.supplierPart) ?? null;
    return [component.ref, {
      device,
      pinNets: new Map((component.connections ?? []).map(connection => [String(connection.pin), connection.net])),
      // A host is what a net can belong to: a device with more than two pins, other than a connector.
      host: !passives.has(component.ref) && device !== null && device.category !== 'connector' && (device.pins?.length ?? 0) > 2,
    }];
  }));
  const netsOf = ref => [...new Set([...parts.get(ref).pinNets.values()].filter(net => net != null))];
  const on = new Map();
  for (const ref of parts.keys()) for (const net of netsOf(ref)) on.set(net, [...(on.get(net) ?? []), ref]);
  const hostsOf = net => (on.get(net) ?? []).filter(ref => parts.get(ref).host);
  // A ground is what the devices' ground pins are on; GND until a device with a ground pin is known.
  const grounds = new Set([...parts.values()].flatMap(part => (part.device?.pins ?? []).filter(pin => pin.kind === 'ground').map(pin => part.pinNets.get(String(pin.number)))).filter(net => net != null));
  if (!grounds.size) grounds.add('GND');
  const near = [];
  const fed = new Map();
  for (const ref of parts.keys()) {
    if (passives.get(ref)?.kind !== 'capacitor') continue;
    const nets = netsOf(ref);
    const rail = (circuit.power ?? []).map(rail => rail.net).find(net => nets.includes(net) && nets.some(other => other !== net && grounds.has(other)));
    if (!rail) continue;
    const served = [...new Set(hostsOf(rail).filter(host => (parts.get(host).device.pins ?? []).some(pin => ['power', 'output'].includes(pin.kind) && parts.get(host).pinNets.get(String(pin.number)) === rail)))];
    if (!served.length) continue;
    near.push({ refs: [ref, ...served], relation: 'near', distance: NEAR_MIL, reason: `${ref} 是 ${rail} 的去耦电容` });
    fed.set(rail, { caps: [...(fed.get(rail)?.caps ?? []), ref], served: [...new Set([...(fed.get(rail)?.served ?? []), ...served])] });
  }
  for (const [rail, { caps, served }] of fed) {
    if (served.length > 1 && caps.length >= served.length) for (const ref of served) near.push({ refs: [ref, ...caps], relation: 'near', distance: NEAR_MIL, forDevice: true, reason: `${ref} 由 ${rail} 供电，去耦电容要在旁边` });
  }
  for (const [ref, part] of parts) {
    // Two-terminal parts: resistors, capacitors, and library devices with two pins (crystals, inductors, diodes). A
    // connector keeps to the board edge instead.
    if (!(passives.has(ref) || part.device?.pins?.length === 2) || part.device?.category === 'connector') continue;
    const reached = netsOf(ref).flatMap(net => (hostsOf(net).length === 1 ? [{ net, host: hostsOf(net)[0] }] : []));
    if (reached.length) near.push({ refs: [ref, ...new Set(reached.map(item => item.host))], relation: 'near', distance: NEAR_MIL, reason: `${ref} 通过 ${reached.map(item => item.net).join('、')} 只接到 ${[...new Set(reached.map(item => item.host))].join('、')}` });
  }
  const apart = [];
  for (const [sensor, part] of parts) {
    if (!part.device?.sensesTemperature) continue;
    for (const [heater, other] of parts) if (other.device?.heats) apart.push({ refs: [sensor, heater], relation: 'apart', distance: APART_MIL, reason: `${sensor} 是温湿度传感器，${heater} 发热` });
  }
  const seen = new Set();
  return [...near, ...apart].filter(relation => {
    const key = `${relation.relation}:${[...relation.refs].sort().join(',')}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The pairs the model asked for itself, as relations of the same shape. One that is not two different components of the circuit is said, not guessed. */
function declaredSpacing(spacing, circuit, errors) {
  const refs = new Set((circuit.components ?? []).map(component => component.ref));
  return (Array.isArray(spacing) ? spacing : []).flatMap(item => {
    const pair = Array.isArray(item?.refs) ? item.refs : [];
    if (pair.length !== 2 || pair[0] === pair[1] || pair.some(ref => !refs.has(ref)) || !['near', 'apart'].includes(item.relation)) {
      errors.push('spacing 的每一条要是 {refs:[位号1,位号2], relation:"near" 或 "apart", reason}，refs 是电路中两个不同的位号。');
      return [];
    }
    return [{ refs: pair, relation: item.relation, distance: item.relation === 'near' ? NEAR_MIL : APART_MIL, declared: true, reason: String(item.reason ?? '') || '模型要求' }];
  });
}

/** Distance between the closest pads of two placed parts. */
const nearestGap = (one, other) => Math.min(...one.map(a => Math.min(...other.map(b => rectangleGap(a, b)))));

/**
 * Whether the parts stand as a proximity relation asks. `moved` is one part at a position it is considered for; a
 * relation whose first part is not placed holds.
 */
function relationHolds(relation, padsOf, moved = null) {
  const padsAt = ref => (moved?.ref === ref ? moved.pads : padsOf.get(ref)?.pads);
  const [first, ...others] = relation.refs;
  if (!padsAt(first)) return true;
  const gaps = others.map(ref => (padsAt(ref) ? nearestGap(padsAt(first), padsAt(ref)) : Infinity));
  return relation.relation === 'near' ? gaps.some(gap => gap <= relation.distance + PROXIMITY_TOLERANCE_MIL) : gaps.every(gap => gap >= relation.distance - PROXIMITY_TOLERANCE_MIL);
}

/**
 * The closest two pads of two components: how far apart, on which axis they lie apart, and how far one of them would
 * have to move along it for the spacing wanted.
 */
function closestPads(padsOf, refs, clearanceMil) {
  let worst = null;
  for (const a of padsOf.get(refs[0]).pads) for (const b of padsOf.get(refs[1]).pads) {
    const gap = rectangleGap(a, b);
    if (!worst || gap < worst.gap) worst = { gap, pads: [a, b] };
  }
  const axis = Math.abs(worst.pads[0].x - worst.pads[1].x) >= Math.abs(worst.pads[0].y - worst.pads[1].y) ? 'x' : 'y';
  const breadth = axis === 'x' ? 'halfW' : 'halfH';
  // How far apart they are on that axis; below zero, how far they overlap.
  const apart = Math.abs(worst.pads[0][axis] - worst.pads[1][axis]) - (worst.pads[0][breadth] + worst.pads[1][breadth]);
  return { ...worst, axis, shift: Math.ceil((clearanceMil + 5 - apart) / SCHEMATIC_GRID_MIL) * SCHEMATIC_GRID_MIL };
}

/**
 * Pads too close are set apart by the Agent, as pins are set on the grid. A model that puts two-terminal parts at a
 * pitch of its own leaves 29.6 mil between pads where 30 are asked for, and a model answering without thinking set
 * capacitors down on the chip they decouple and moved them onto each other instead of apart: with five rounds to mend
 * it, it did not, and six runs in twenty-seven were lost to that (2026-12-14). Each time, the pair of pads closest
 * together is set the spacing apart along the axis they lie apart on, by the least move that does. The part with
 * fewer pads gives way; where the board's edge or a keepout stops it, the other one moves the other way.
 * A part that has no room where it was set, because two others hem it in, goes to the nearest free spot along an
 * axis: a model answering without thinking was told to move one resistor up and the next round down, spent its five
 * rounds that way and lost the run (2026-12-17). Says whether nothing is left too close; what could not be set right
 * stays for the model, which is told how far. `keep(ref, pads)` says whether a part may stand at a position: the Agent
 * does not move a part to where it breaks a proximity relation the layout stood in (a decoupling capacitor set apart
 * from its device, a sensor set down beside what heats it). `gather` are the near relations: a two-terminal part that
 * has to sit next to a device and was set down far from it is brought next to it, to the free spot within reach that
 * is nearest to where it stood. The model is told these relations before it places a part; of 272 layouts it made
 * without being told (2026-12-17), 155 broke one, most often by a capacitor or a resistor 500 mil from its device.
 */
function straightenPlacement(padsOf, placements, outline, keepouts, { clearanceMil = LAYOUT_CLEARANCE_MIL, edgeMarginMil = EDGE_MARGIN_MIL, keep = null, gather = [] } = {}) {
  const movedBy = (entry, axis, by) => entry.pads.map(pad => ({ ...pad, [axis]: pad[axis] + by }));
  const fits = pads => pads.every(pad => pad.x - pad.halfW - outline.left >= edgeMarginMil && outline.right - (pad.x + pad.halfW) >= edgeMarginMil && pad.y - pad.halfH - outline.bottom >= edgeMarginMil && outline.top - (pad.y + pad.halfH) >= edgeMarginMil)
    && keepouts.every(box => !pads.some(pad => overlaps(pad, box)));
  const settle = (ref, axis, by) => {
    const entry = padsOf.get(ref);
    entry.pads = movedBy(entry, axis, by);
    // The model's list holds this same placement object. Adding to both moved a nudged part twice on the list of
    // what is left to check while its pads moved once, so a sound layout was refused with "move it -5 mil"
    // (2026-12-17, two of the ten fixed cases). Move the entry, then copy its value into the list.
    entry.placement = { ...entry.placement, [axis]: entry.placement[axis] + by };
    placements.find(item => item.ref === ref)[axis] = entry.placement[axis];
  };
  const refs = [...padsOf.keys()];
  const worstPair = () => {
    let worst = null;
    for (let i = 0; i < refs.length; i += 1) for (let j = i + 1; j < refs.length; j += 1) {
      const pair = closestPads(padsOf, [refs[i], refs[j]], clearanceMil);
      if (pair.gap < clearanceMil && (!worst || pair.gap < worst.gap)) worst = { ...pair, refs: [refs[i], refs[j]] };
    }
    return worst;
  };
  let nothingTooClose = false;
  for (let round = 0; round < 50; round += 1) {
    const worst = worstPair();
    if (!worst) { nothingTooClose = true; break; }
    const order = [1, 0].sort((one, other) => padsOf.get(worst.refs[one]).pads.length - padsOf.get(worst.refs[other]).pads.length);
    let gaveWay = false;
    for (const side of order) {
      // Away from the other part: by where the two parts stand, and by where the two pads lie when the parts share a spot.
      const towards = Math.sign(padsOf.get(worst.refs[1]).placement[worst.axis] - padsOf.get(worst.refs[0]).placement[worst.axis]) || Math.sign(worst.pads[1][worst.axis] - worst.pads[0][worst.axis]) || 1;
      const by = (side === 1 ? towards : -towards) * worst.shift;
      const moved = movedBy(padsOf.get(worst.refs[side]), worst.axis, by);
      if (!fits(moved) || (keep && !keep(worst.refs[side], moved))) continue;
      settle(worst.refs[side], worst.axis, by);
      gaveWay = true;
      break;
    }
    if (!gaveWay) break;
  }
  // A part's body is taken to be the box round its pads: a module's pads go round its body, so nothing is set down
  // on top of it. A spot is free when that box keeps the clearance from every other body.
  const bodyOf = pads => ({ left: Math.min(...pads.map(pad => pad.x - pad.halfW)), right: Math.max(...pads.map(pad => pad.x + pad.halfW)), bottom: Math.min(...pads.map(pad => pad.y - pad.halfH)), top: Math.max(...pads.map(pad => pad.y + pad.halfH)) });
  const bodies = new Map(refs.map(ref => [ref, bodyOf(padsOf.get(ref).pads)]));
  const clearOfOthers = (ref, body) => refs.every(other => other === ref || body.right + clearanceMil <= bodies.get(other).left || bodies.get(other).right + clearanceMil <= body.left || body.top + clearanceMil <= bodies.get(other).bottom || bodies.get(other).top + clearanceMil <= body.bottom);
  const reach = Math.max(outline.right - outline.left, outline.top - outline.bottom);
  for (let relocations = 0; !nothingTooClose && relocations < 12; relocations += 1) {
    const worst = worstPair();
    if (!worst) break;
    // Either part may go, by the least move that frees it; an antenna is never moved, its side of the board is the design.
    let spot = null;
    for (const ref of worst.refs) {
      if (padsOf.get(ref).antenna) continue;
      for (const axis of ['x', 'y']) for (const sign of [1, -1]) {
        // The first free shift in a direction is the least one there; directions are dropped once a nearer spot is found.
        for (let by = sign * SCHEMATIC_GRID_MIL; Math.abs(by) <= reach && Math.abs(by) < Math.abs(spot?.by ?? Infinity); by += sign * SCHEMATIC_GRID_MIL) {
          const pads = movedBy(padsOf.get(ref), axis, by);
          if (!fits(pads) || !clearOfOthers(ref, bodyOf(pads)) || (keep && !keep(ref, pads))) continue;
          spot = { ref, axis, by, body: bodyOf(pads) };
          break;
        }
      }
    }
    if (!spot) break;
    settle(spot.ref, spot.axis, spot.by);
    bodies.set(spot.ref, spot.body);
  }
  for (const relation of gather) {
    const [first, ...others] = relation.refs;
    if (!padsOf.has(first) || others.some(ref => !padsOf.has(ref)) || relationHolds(relation, padsOf)) continue;
    const gap = (one, another) => nearestGap(padsOf.get(one).pads, padsOf.get(another).pads);
    const twoTerminal = ref => padsOf.get(ref).pads.length <= 2;
    // A part taken away from where it stands: what still holds with it gone does not depend on it.
    const away = ref => ({ ref, pads: padsOf.get(ref).pads.map(pad => ({ ...pad, x: pad.x + 1e7 })) });
    const alone = (device, part) => gather.some(other => other.forDevice && other.refs[0] === device) && gather.filter(other => other.forDevice && other.refs[0] === device).every(other => !relationHolds(other, padsOf, away(part)));
    // What goes, and the device it goes to. A part goes next to the device that has no part of its own yet, else the
    // one nearest to it; a device that has none is given the nearest two-terminal part that is not the only one next
    // to another device.
    let part; let host;
    if (twoTerminal(first)) {
      const hosts = others.map(ref => ({ ref, gap: gap(first, ref) })).sort((one, other) => one.gap - other.gap);
      part = { ref: first, gap: hosts[0].gap };
      host = hosts.find(item => alone(item.ref, first) && item.gap <= GATHER_LIMIT_FACTOR * relation.distance) ?? hosts[0];
    } else {
      host = { ref: first };
      part = others.filter(twoTerminal).map(ref => ({ ref, gap: gap(ref, first) })).sort((one, other) => one.gap - other.gap)
        .find(item => gather.filter(other => other !== relation && other.refs[0] !== item.ref && other.refs.includes(item.ref)).every(other => !relationHolds(other, padsOf) || relationHolds(other, padsOf, away(item.ref))));
    }
    // One set down at the far end of the board is where the model meant something: it is left for the model to move.
    if (!part || part.gap > GATHER_LIMIT_FACTOR * relation.distance) continue;
    const entry = padsOf.get(part.ref);
    const home = entry.placement;
    const own = bodyOf(entry.pads);
    const box = bodies.get(host.ref);
    // Anchor positions on a 25 mil grid over the host's body and the reach round it, the part's own extent allowed for.
    const step = 25;
    const from = { x: box.left - relation.distance - (own.right - home.x), y: box.bottom - relation.distance - (own.top - home.y) };
    const to = { x: box.right + relation.distance - (own.left - home.x), y: box.top + relation.distance - (own.bottom - home.y) };
    let spot = null;
    for (let x = Math.ceil(from.x / step) * step; x <= to.x; x += step) {
      for (let y = Math.ceil(from.y / step) * step; y <= to.y; y += step) {
        const far = Math.hypot(x - home.x, y - home.y);
        if (far >= (spot?.far ?? Infinity)) continue;
        const pads = entry.pads.map(pad => ({ ...pad, x: pad.x - home.x + x, y: pad.y - home.y + y }));
        if (!fits(pads) || !clearOfOthers(part.ref, bodyOf(pads)) || (keep && !keep(part.ref, pads)) || !relationHolds(relation, padsOf, { ref: part.ref, pads })) continue;
        spot = { x, y, far };
      }
    }
    if (!spot) continue;
    settle(part.ref, 'x', spot.x - home.x);
    settle(part.ref, 'y', spot.y - home.y);
    bodies.set(part.ref, bodyOf(entry.pads));
  }
  return !worstPair();
}

/** The layout against real library footprints and the antenna rule, before anything is written to the EDA. `passives` are the library parts chosen for the resistors and capacitors. */
function validateLayout(layout, circuit, footprints, catalog, passives = new Map()) {
  const errors = [];
  const outline = layout?.outline ?? {};
  if (!['left', 'right', 'bottom', 'top'].every(key => Number.isFinite(outline[key])) || !(outline.left < outline.right && outline.bottom < outline.top)) errors.push('outline 需要是 left < right、bottom < top 的矩形。');
  const byPart = new Map(footprints.map(device => [device.partNumber, device]));
  const antennas = new Map(catalog.filter(device => device.antenna).map(device => [device.supplierPart, device.antenna]));
  const padsOf = new Map();
  const keepouts = Array.isArray(layout?.keepouts) ? layout.keepouts : [];
  const placements = Array.isArray(layout?.placements) ? layout.placements : [];
  // A library device is the part the model named; a passive is the part the library chose for it.
  const supplierPartOf = new Map((circuit.components ?? []).map(component => [component.ref, passives.get(component.ref)?.supplierPart ?? component.part?.supplierPart]));
  for (const component of circuit.components ?? []) {
    const placement = placements.find(item => item.ref === component.ref);
    const supplierPart = supplierPartOf.get(component.ref);
    const device = byPart.get(supplierPart);
    if (!placement || !['x', 'y'].every(key => Number.isFinite(placement[key])) || ![0, 90, 180, 270].includes(placement.rotation)) {
      errors.push(`${component.ref}: 需要 {ref,x,y,rotation}，rotation 只能是 0、90、180、270。`);
      continue;
    }
    // Without its footprint a part is not placed here at all, and is said so below.
    if (!device?.footprintPads?.length) continue;
    if (placement.rotation % 180 !== 0 && (device.footprintPads?.length ?? 0) > 2) errors.push(`${component.ref}: 焊盘多于两个的器件只能旋转 0 或 180。`);
    const pads = padRectangles(device, placement.rotation).map(pad => ({ ...pad, x: pad.x + placement.x, y: pad.y + placement.y }));
    padsOf.set(component.ref, { pads, placement, antenna: antennas.get(supplierPart) ?? null });
  }
  for (const ref of placements.map(item => item.ref)) {
    if (!(circuit.components ?? []).some(component => component.ref === ref)) errors.push(`placements 里的 ${ref} 不在电路中。`);
    // A part the library gave no footprint for even when asked again: said as it is. The model can do nothing about
    // it in a layout round, the circuit being fixed there.
    else if (!padsOf.has(ref)) errors.push(`${ref}: 器件库里读不到 ${supplierPartOf.get(ref) ?? '这个器件'} 的封装数据（已重读），Agent 没法核对这只器件的摆放。`);
  }
  // What has to sit next to what: read from the circuit, and what the model asked for itself.
  const relations = [...proximityOf(circuit, catalog, passives), ...declaredSpacing(layout?.spacing, circuit, errors)];
  if (errors.length) return { errors, antenna: null, proximity: [] };
  // Pads a hair too close are set apart here, to positions that keep the relations the layout stood in; what is left
  // is the model's to move, and is said with how far.
  const held = relations.filter(relation => relationHolds(relation, padsOf));
  straightenPlacement(padsOf, placements, outline, keepouts, {
    keep: (ref, pads) => held.every(relation => !relation.refs.includes(ref) || relationHolds(relation, padsOf, { ref, pads })),
    gather: relations.filter(relation => relation.relation === 'near'),
  });
  const ir = {
    components: circuit.components.filter(component => padsOf.has(component.ref)).map(component => ({ ref: component.ref, supplierPart: supplierPartOf.get(component.ref) })),
    pcb: { outline, placements: Object.fromEntries([...padsOf].map(([ref, { placement }]) => [ref, placement])) },
  };
  for (const issue of placementIssues(ir, footprints, { clearanceMil: LAYOUT_CLEARANCE_MIL, edgeMarginMil: EDGE_MARGIN_MIL })) {
    errors.push(issue.kind === 'pad_clearance' ? (() => { const near = closestPads(padsOf, issue.refs, LAYOUT_CLEARANCE_MIL); return `${issue.refs.join(' 与 ')} 的焊盘只相隔 ${issue.gapMil} mil（${issue.pads}），至少需要 ${LAYOUT_CLEARANCE_MIL} mil：请把 ${issue.refs[1]} 沿 ${near.axis} 方向远离 ${issue.refs[0]} 挪至少 ${near.shift} mil。`; })()
      : issue.kind === 'pad_outside_outline' ? outsideOutline(issue, EDGE_MARGIN_MIL) : `${issue.ref}: 库里没有器件 ${issue.supplierPart} 的封装数据。`);
  }
  for (const box of keepouts) {
    if (!(box.name && ['left', 'right', 'bottom', 'top'].every(key => Number.isFinite(box[key])) && box.left < box.right && box.bottom < box.top)) errors.push(`keepout ${box.name ?? '(未命名)'} 需要是 left < right、bottom < top 的矩形。`);
    for (const [ref, { pads, antenna }] of padsOf) {
      if (antenna) continue;
      if (pads.some(pad => overlaps(pad, box))) errors.push(`${ref} 的焊盘落入了净空区 ${box.name}。`);
    }
  }
  const proximity = [];
  for (const relation of relations) {
    if (relationHolds(relation, padsOf)) continue;
    const [first, ...others] = relation.refs;
    const gap = Math.round(Math.min(...others.map(ref => nearestGap(padsOf.get(first).pads, padsOf.get(ref).pads))));
    const message = relation.relation === 'near'
      ? `${first} 要靠近 ${others.join(' 或 ')}（${relation.reason}）：现在相隔 ${gap} mil，要在 ${relation.distance} mil 以内。`
      : `${first} 要远离 ${others[0]}（${relation.reason}）：现在只相隔 ${gap} mil，至少要隔开 ${relation.distance} mil。`;
    errors.push(message);
    proximity.push({ message, declared: relation.declared === true });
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
  return { errors, antenna, proximity };
}

/**
 * Symbols on the schematic sheet. The tallest symbols go in the lowest rows, rows wrap by width, and no pin
 * lead wire can touch a neighbour: the pin nets come back from the EDA through those wires. Throws when the
 * symbols do not fit on one sheet. `fixed` are positions to keep (a revision leaves the symbols it did not
 * touch where they were); everything else is packed above them.
 */
/**
 * Wires on the pins of a sub-part other than the first. A symbol made of several sub-parts (a dual comparator, four
 * gates in one package) is placed as its first one only, and a wire meant for another lands on a pin of the first.
 * Three EDA attempts of a light sensor board went on finding that out on 2026-12-17: the unused comparator's inputs
 * and output were tied to ground, as unused inputs often are, and the sheet came back with every net in a heap.
 * Pins the first sub-part has as well (power on an op-amp) are no others'.
 */
function otherUnitsWired(circuit, passives, footprints) {
  const byPart = new Map(footprints.map(device => [device.partNumber, device]));
  return circuit.components.flatMap(component => {
    const pins = byPart.get(passives.get(component.ref)?.supplierPart ?? component.part?.supplierPart)?.symbolPins ?? [];
    const first = new Set(pins.filter(pin => !pin.subPart).map(pin => String(pin.pinNumber)));
    const others = pins.filter(pin => !first.has(String(pin.pinNumber)));
    const wired = component.connections.filter(connection => connection.net != null && others.some(pin => String(pin.pinNumber) === String(connection.pin)));
    return wired.length ? [`${component.ref}: 它的符号有 ${new Set(pins.map(pin => pin.subPart)).size} 个单元，Agent 只放得下第一个单元，其余单元的引脚（${[...new Set(others.map(pin => pin.pinNumber))].join('、')}）只能悬空（net 填 null）；现在接了网络：${wired.map(connection => `${connection.pin} 接 ${connection.net}`).join('、')}。两个单元都要用的电路，换成两颗只有一个单元的器件（可用器件里没有就写 need）。`] : [];
  });
}

function schematicLayout(components, footprints, passives = new Map(), fixed = {}) {
  const byPart = new Map(footprints.map(device => [device.partNumber, device]));
  const pinsOf = component => byPart.get(passives.get(component.ref)?.supplierPart ?? component.part?.supplierPart)?.symbolPins ?? [];
  const widest = (component, accept) => Math.max(20, ...pinsOf(component).filter(pin => accept(pin.side)).map(pin => Math.abs(pin.x)));
  // How far a symbol reaches from its anchor once its lead wires are drawn: sideways by its farthest pin plus a
  // lead; up and down by its body (its farthest pin, at least 20 mil) plus a lead wherever a pin points that way.
  const leftOf = component => widest(component, side => side === 'left') + SCHEMATIC_LEAD_MIL;
  const rightOf = component => widest(component, side => side !== 'left') + SCHEMATIC_LEAD_MIL;
  const bodyOf = component => Math.max(20, ...pinsOf(component).map(pin => Math.abs(pin.y)));
  const reach = (component, side) => Math.max(bodyOf(component), ...pinsOf(component).filter(pin => pin.side === side).map(pin => Math.abs(pin.y) + SCHEMATIC_LEAD_MIL));
  const below = component => reach(component, 'bottom');
  const above = component => reach(component, 'top');
  const anchored = components.filter(component => fixed[component.ref]);
  // Tallest first, so that the rows that hold the tall symbols are the low ones.
  const ordered = components.filter(component => !fixed[component.ref])
    .sort((a, b) => (above(b) + below(b)) - (above(a) + below(a)) || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
  // Every pin and wire end has to sit on the sheet's grid. Rows of unlike symbols add up to half a mil, and rounding
  // the anchor to a whole mil left the pins off it: a real run of an LM2596 board lost two EDA attempts to 19
  // NETOBJECTONGRID warnings. An anchor is set so that the symbol's first pin lands on the grid, which also covers a
  // symbol whose own pins are shifted off it.
  const latticeOf = component => pinsOf(component)[0] ?? { x: 0, y: 0 };
  const anchor = (value, offset) => Math.round((value + offset) / SCHEMATIC_GRID_MIL) * SCHEMATIC_GRID_MIL - offset;
  const usable = SHEET.right - SHEET.left;
  const widthOf = component => leftOf(component) + rightOf(component) + SCHEMATIC_GAP_MIL;
  const heightOf = component => above(component) + below(component);
  // A row is as tall as its tallest symbol. Beside a symbol that stands much taller than all the others, the shorter
  // ones go in shelves one over the other, in the height that would else be left empty either side of it. A controller
  // board of 33 symbols did not fit on the sheet twice in thirteen runs (2026-12-13): six symbols to a row, seven
  // rows, and three shelves' room beside its controller.
  const rows = [];
  while (ordered.length >= 2 && heightOf(ordered[0]) >= 2 * heightOf(ordered[1]) + SCHEMATIC_ROW_GAP_MIL) {
    const centre = ordered[0];
    // What fits either side of it: half the sheet less half the tall symbol, the gaps either side of it, and the
    // grid's rounding.
    const side = Math.floor((usable - (leftOf(centre) + rightOf(centre)) - 3 * SCHEMATIC_GAP_MIL) / 2) - SCHEMATIC_GRID_MIL;
    const shelves = [[], []];
    let taken = 1;
    for (const component of ordered.slice(1)) {
      const width = widthOf(component);
      const height = heightOf(component);
      // The first side whose current shelf has room; else the first that has room for one more shelf.
      const hasRoom = list => list.length > 0 && list.at(-1).width + width <= side;
      const takesAnother = list => width <= side && (!list.length || list.at(-1).top + SCHEMATIC_ROW_GAP_MIL + height <= heightOf(centre));
      const place = shelves.findIndex(hasRoom) >= 0 ? shelves.findIndex(hasRoom) : shelves.findIndex(takesAnother);
      if (place < 0) break;
      const list = shelves[place];
      const last = list.at(-1);
      if (last && last.width + width <= side) { last.items.push(component); last.width += width; }
      else list.push({ items: [component], width, height, bottom: last ? last.top + SCHEMATIC_ROW_GAP_MIL : 0, top: (last ? last.top + SCHEMATIC_ROW_GAP_MIL : 0) + height });
      taken += 1;
    }
    rows.push({ centre, below: below(centre), above: above(centre), shelves });
    ordered.splice(0, taken);
  }
  let row = null;
  for (const component of ordered) {
    const item = { ref: component.ref, left: leftOf(component), right: rightOf(component), below: below(component), above: above(component), lattice: latticeOf(component) };
    const width = item.left + item.right + SCHEMATIC_GAP_MIL;
    if (!row || row.width + width > usable) {
      row = { items: [], width: 0, below: 0, above: 0, y: 0 };
      rows.push(row);
    }
    row.items.push(item);
    row.width += width;
    row.below = Math.max(row.below, item.below);
    row.above = Math.max(row.above, item.above);
  }
  const placement = Object.fromEntries(anchored.map(component => [component.ref, { x: anchor(fixed[component.ref].x, latticeOf(component).x), y: anchor(fixed[component.ref].y, latticeOf(component).y) }]));
  let top = SHEET.bottom;
  for (const component of anchored) top = Math.max(top, fixed[component.ref].y + above(component));
  // Each row keeps its clearance above what is under it, and the tallest symbol in the row sets where it ends.
  // A row of two-terminal parts is no taller than the parts are: the fifth real run of B-prime (18 symbols) did
  // not fit when every row was given room for lead wires above and below it.
  for (const [index, current] of rows.entries()) {
    const clearance = index === 0 ? SCHEMATIC_LEAD_MIL + (anchored.length ? SCHEMATIC_ROW_GAP_MIL : 0) : SCHEMATIC_ROW_GAP_MIL;
    // The row sits where its tallest symbol keeps its clearance; each symbol then keeps its own lattice on the grid.
    current.y = top + clearance + current.below;
    top = current.y + current.above;
    if (top > SHEET.top || (current.items ? current.width - SCHEMATIC_GAP_MIL : widthOf(current.centre) - SCHEMATIC_GAP_MIL) > usable) {
      throw new Error(`这些器件的符号放不进一张图纸（需要 ${rows.length} 行，最高到 ${Math.round(top)} mil，图幅上边约 ${SHEET.top} mil）。`);
    }
    if (!current.centre) {
      let x = SHEET.centreX - current.width / 2 + SCHEMATIC_GAP_MIL / 2;
      for (const item of current.items) {
        placement[item.ref] = { x: anchor(x + item.left, item.lattice.x), y: anchor(current.y, item.lattice.y) };
        x += item.left + item.right + SCHEMATIC_GAP_MIL;
      }
      continue;
    }
    // The tall symbol in the middle of the sheet, its reach with the leads centred there; a shelf of shorter ones
    // starts at each side of it.
    const reach = (leftOf(current.centre) + rightOf(current.centre)) / 2;
    placement[current.centre.ref] = { x: anchor(SHEET.centreX - reach + leftOf(current.centre), latticeOf(current.centre).x), y: anchor(current.y, latticeOf(current.centre).y) };
    const start = [SHEET.left + SCHEMATIC_GAP_MIL / 2, SHEET.centreX + reach + SCHEMATIC_GAP_MIL];
    for (const [side, list] of current.shelves.entries()) {
      for (const shelf of list) {
        let x = start[side];
        for (const component of shelf.items) {
          placement[component.ref] = { x: anchor(x + leftOf(component), latticeOf(component).x), y: anchor(current.y - current.below + shelf.bottom + below(component), latticeOf(component).y) };
          x += widthOf(component);
        }
      }
    }
  }
  return placement;
}

/** The model's circuit and layout as a design IR the shared EDA executor can run. */
function toDesignIr(circuit, { passives, layout, footprints, antenna, summary, bindings, fixed = {} }) {
  const ground = circuit.nets.find(net => /^gnd$/i.test(net));
  const power = new Map((circuit.power ?? []).map(rail => [rail.net, rail.voltageV]));
  const placement = schematicLayout(circuit.components, footprints, passives, fixed);
  const components = circuit.components.map(component => ({
    ref: component.ref,
    supplierPart: passives.get(component.ref)?.supplierPart ?? component.part.supplierPart,
    placement: placement[component.ref],
    connections: component.connections.map(connection => ({ symbolPin: String(connection.pin), netlistPins: [String(connection.pin)], ...(connection.net == null ? { type: 'no_connect' } : { type: 'net', net: connection.net }) })),
  }));
  return {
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
      placements: Object.fromEntries(layout.placements.map(item => [item.ref, { x: item.x, y: item.y, rotation: item.rotation }])),
      routeNets: routableNets({ components }),
      keepouts: layout.keepouts ?? [],
      ...(antenna ? { antenna } : {}),
    },
    scope: {
      level: 'schematic_and_pcb',
      designStatus: 'provisional',
      unresolved: [
        '电路由模型根据器件知识设计，通过了确定性规则校验、EDA 回读和 DRC，但没有经过独立的工程审核。',
        '净空区是 EDA 里禁止走线、填充和覆铜的规则区域，其他器件不进入净空区只按焊盘做了几何检查；净空区该放多大取自器件知识，没有经过射频方面的审核；USB 阻抗、ESD、热和库存未签核。',
        '本 IR 不表示可投板或已完成实板验证。',
      ],
    },
    source: { designer: 'model', summary, bindings },
  };
}

/** The circuit as a netlist, in the shape the EDA readback has, so the same requirement check runs on both. */
const designNetlist = circuit => Object.fromEntries(circuit.components.map(component => [component.ref, Object.fromEntries(component.connections.map(connection => [String(connection.pin), connection.net ?? '']))]));

/** What the requirement check needs to know about each placed component: its names and its pin names. */
function deviceMap(circuit, catalog, passives) {
  const byPart = new Map(catalog.map(device => [device.supplierPart, device]));
  return Object.fromEntries(circuit.components.map(component => {
    const device = byPart.get(component.part.supplierPart);
    const passive = passives.get(component.ref);
    return [component.ref, {
      supplierPart: passive?.supplierPart ?? component.part.supplierPart ?? null,
      name: device?.name ?? passive?.name ?? null,
      description: device?.description ?? null,
      // What the device's own datasheet says about it: a part number like KT-0603R never says "LED", its datasheet does.
      facts: (device?.facts ?? []).map(fact => fact.value).join('\n'),
      pins: Object.fromEntries((device?.pins ?? []).map(pin => [String(pin.number), pin.name])),
      pinKinds: Object.fromEntries((device?.pins ?? []).map(pin => [String(pin.number), pin.kind])),
      category: device?.category ?? null,
      outputCurrentMA: device?.outputCurrentMA ?? null,
      outputCurrentTopic: device?.outputCurrentTopic ?? null,
    }];
  }));
}

/**
 * Model-driven designer: the model designs the circuit and the layout; deterministic validators, the live
 * library footprints, and EDA results are fed back to it until the design passes. No circuit is hardcoded.
 * `feedback` is { stage: 'schematic' | 'layout', errors } from the last EDA execution and `previous` the
 * design it ran: a layout failure keeps the circuit and only redesigns the placement.
 */
// A named device the Agent could not get and asked the user about: when the user agrees to another, the requirement
// has to let go of the name, or its check refuses the board the designer makes from the answer. The parser is told so
// when it reads the dialogue and mostly does it; twice in two days it kept the name (a boost module on 2026-12-14,
// a lamp-strip controller on 2026-12-12), and each run was lost after the user had already agreed. So the Agent asks
// once more, pointedly, about each such device.
const REPLACED_SCHEMA = { type: 'object', additionalProperties: false, required: ['agreed', 'device'], properties: { agreed: { type: 'boolean' }, device: { type: ['string', 'null'] } } };
const REPLACED_INSTRUCTIONS = 'input 是一段对话：wish2pcb 的 Agent 就一个点名的器件提了问（它在器件库里找不到这个器件，或者学不了），用户作了回答。只判断一件事：用户是否同意把 input.device 换成别的器件。同意时输出 { "agreed": true, "device": null }（不再限定是哪个器件），或 { "agreed": true, "device": "用户同意改用的名称或种类" }；用户不同意、答非所问或没有回答时输出 { "agreed": false, "device": null }。只输出 JSON。';
// Datasheets the user gave of their own accord, in what they wrote: a link to a PDF, or a path to one that is there.
// They are never asked for; a user who brings one (2026-12-17) has it used before the library's link and the web.
// A path is found by its end: from the last punctuation mark before ".pdf" to that, and if that whole stretch is not
// a file, from where a path starts in it (a drive letter, ~/, ./, ../), dropping a leading word at a time, for
// "手册在 D:/我的文档/XL6009 手册.pdf" has spaces of its own.
const PDF_END = /\.pdf(?:\?[^\s，。；："'<>（）()【】]*)?/gi;
const NOT_IN_A_REFERENCE = /[\n，。；：,;"'<>|（）()【】]/;
const PATH_START = /(?:[a-z]:[\\/]|~[\\/]|\.{1,2}[\\/])/i;
function datasheetReferences(text) {
  const written = String(text ?? '');
  const found = [];
  for (const match of written.matchAll(PDF_END)) {
    let start = match.index;
    while (start > 0 && !NOT_IN_A_REFERENCE.test(written[start - 1])) start -= 1;
    const stretch = written.slice(start, match.index + match[0].length).trim();
    const link = /https?:\/\/[^\s，。；："'<>（）()【】]+/i.exec(stretch);
    if (link) { found.push(link[0]); continue; }
    const local = [stretch];
    if (PATH_START.test(stretch)) local.push(stretch.slice(stretch.search(PATH_START)));
    const words = local[local.length - 1].split(/\s+/);
    for (let dropped = 1; dropped < words.length; dropped += 1) local.push(words.slice(dropped).join(' '));
    const path = local.find(candidate => fs.existsSync(candidate));
    if (path) found.push(path);
  }
  return [...new Set(found)];
}
// Said to the circuit model when the user brought a datasheet: it names the part as usual, the Agent does the rest.
const GIVEN_NOTE = '\n用户随需求给了数据手册（见 input.datasheets）。需要其中的器件时照常把它写进 part.need（写确切型号），Agent 会用用户给的这份数据手册学会它；不要向用户要数据手册，也不要问它的引脚。';
async function followTheAnswers(requirements, dialogue, ask, record = () => {}) {
  const functions = [];
  let asked = 0;
  for (const fn of requirements.functions) {
    const question = dialogue.flatMap(round => round.questions ?? []).find(text => typeof text === 'string' && fn.device && mentions(fn.device, text) && /换|替换|改用|instead of|replace/i.test(text));
    const answer = question ? dialogue.filter(round => (round.questions ?? []).includes(question)).map(round => round.answer).filter(Boolean).join('\n') : '';
    // Asked at most twice in a run, and only where the user answered.
    const verdict = question && answer && asked < 2 ? await ask(REPLACED_SCHEMA, 'device_replacement', REPLACED_INSTRUCTIONS, { device: fn.device, question, answer }) : null;
    if (verdict) asked += 1;
    // What the user is said to have agreed to counts as a name only when it is a short one and not the device
    // itself: the same name back is no agreement, and a description is no name to bind a part to.
    const tidy = text => String(text ?? '').trim();
    const sameName = (one, other) => tidy(one).toLowerCase().replace(/[\s_-]/g, '') === tidy(other).toLowerCase().replace(/[\s_-]/g, '');
    const agreedTo = typeof verdict?.device === 'string' && tidy(verdict.device) && tidy(verdict.device).length <= 24 && !/[()（），。;]/.test(tidy(verdict.device)) && !sameName(fn.device, verdict.device) ? tidy(verdict.device) : null;
    const letGo = Boolean(verdict?.agreed) && !sameName(fn.device, verdict.device);
    // The run's record says what was asked about a device and what became of its name.
    if (question) record({ stage: 'named_device', device: fn.device, question, answer, verdict, letGo });
    functions.push(letGo ? { ...fn, device: agreedTo } : fn);
  }
  return { ...requirements, functions };
}

function createDesigner({ sessionId, executable, invoke, apiKey = process.env.OPENAI_API_KEY, model = process.env.OPENAI_MODEL, baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1', fetchImpl = fetch, timeoutMs = 300000, maxRounds = MAX_ROUNDS, record = () => {}, learn, learnedDevices = knownEntries } = {}) {
  // The catalog is read again whenever the Agent learned a device, so the next round designs with its real pins.
  const refreshCatalog = () => withAuditedFirst(auditedCatalog(), learnedCatalog(learnedDevices()));
  let catalog = refreshCatalog();
  // A device the catalog does not have: the need becomes library search terms, the model picks one of the parts
  // the library returned, and the onboarder learns it from its datasheet.
  const lookup = learn ?? (sessionId ? createDeviceLearner({ sessionId, executable, invoke, apiKey, model, baseUrl, fetchImpl, timeoutMs }) : null);
  const ask = async (schema, name, instructions, context) => {
    try {
      // The parser returns { model, requirements }; here the structured output is the design itself.
      return (await createResponsesParser({ apiKey, model, baseUrl, fetchImpl, timeoutMs, schema, schemaName: name, instructions, input: () => JSON.stringify(context) })(null)).requirements;
    } catch (error) {
      // Output the validator cannot read, or a response with no text in it, is one failed round, not the end of the
      // run; anything else is. A real run of an LED lamp ended on "no output_text" after six rounds.
      if (/模型输出不是有效 JSON|模型响应缺少 output_text/.test(error.message)) return null;
      throw error;
    }
  };

  return async function design(requirements, { requestText, dialogue = [], feedback = null, previous = null, revision = null } = {}) {
    const history = [];
    // Datasheets the user gave with the request or in an answer: the Agent learns the parts they are for from them.
    const supplied = datasheetReferences([requestText, ...dialogue.map(round => round.answer)].join('\n'));
    requirements = await followTheAnswers(requirements, dialogue, ask, record);
    const requirement = { text: requestText, lines: describeRequirements(requirements), functions: requirements.functions, connections: requirements.connections, power: requirements.power, constraints: requirements.constraints, dialogue };
    // A failure on the PCB says nothing about the circuit, so the circuit that was already designed is kept.
    const keepCircuit = feedback?.stage === 'layout' && previous?.circuit;
    let circuit = keepCircuit ? previous.circuit : null;
    let passives = keepCircuit ? new Map(previous.passives.map(part => [part.ref, part])) : new Map();
    let requirementCheck = keepCircuit ? previous.requirementChecks : null;
    let errors = [];
    // What the Agent did about devices the catalog lacked: learned ones and what was considered for the rest.
    const learning = [];
    const lookedUp = new Map();
    // A revision works on the board the Agent delivered last (`base`): the model changes that design and says
    // what it is going to touch, and the plan records what it actually changed.
    const base = revision?.design?.designPlan ? revision.design : null;
    const partsOf = ir => Object.fromEntries(ir.components.map(component => [component.ref, component.supplierPart]));
    let changePlan = keepCircuit ? previous.changePlan ?? null : null;
    let declaredChanges = keepCircuit ? previous.declaredChanges ?? null : null;
    // The library's symbol and footprint geometry of the circuit's parts, read once the circuit passes its checks.
    let geometry = null;
    let geometryKey = null;
    // The library now and then answers a part of a batch without its footprint (once in 186 recorded runs, on
    // 2026-12-18: a 100 nF capacitor of a thermometer board), and the layout was then refused five rounds long over a
    // part the model could do nothing about. So the parts that came back without pads are asked for again, twice at
    // most; what still has none is said to the model as it is.
    const readGeometry = parts => {
      let devices = readLibraryFootprints(parts, { sessionId, executable, invoke }).devices;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const lacking = parts.filter(part => !devices.find(device => device.partNumber === part)?.footprintPads?.length);
        if (!lacking.length) break;
        devices = [...devices.filter(device => !lacking.includes(device.partNumber)), ...readLibraryFootprints(lacking, { sessionId, executable, invoke }).devices];
      }
      return devices;
    };
    // Pin headers chosen in the library by size, for the result.
    const headers = new Map();
    // A revision keeps the parts of the board it revises. A pin header the last version chose by size is in its record
    // by its number, which the catalog of the next run does not know: on 2026-12-18 a revision that was to take one LED
    // back was told its own output header was not an available device, replaced it with a socket and declared it.
    for (const header of base?.headers ?? []) catalog = [...catalog.filter(device => device.supplierPart !== header.supplierPart), headerEntry(header)];

    if (!keepCircuit) {
      // Circuit: design, validate against the device knowledge, resolve passives in the live library, repeat.
      let circuitStatus = 'design_failed';
      errors = feedback?.stage === 'schematic' ? [...feedback.errors] : [];
      // A revision works from what was designed last: the round before, or the design the EDA rejected.
      let lastCircuit = base?.circuit ?? previous?.circuit ?? null;
      // A round that only went to the library for a device the catalog lacked is not a failed design. Each device
      // looked up in this run earns one more round, up to twice the usual number: a real run spent all five rounds
      // on three parts it had to learn first and failed with a diode's two pins still to connect.
      for (let attempt = 1; attempt <= Math.min(maxRounds * 2, maxRounds + (lookup ? lookedUp.size : 0)); attempt += 1) {
        const circuitInstructions = `${base ? REVISION_CIRCUIT_INSTRUCTIONS : CIRCUIT_INSTRUCTIONS}${supplied.length ? GIVEN_NOTE : ''}`;
        circuit = await ask(base ? REVISION_CIRCUIT_SCHEMA : CIRCUIT_SCHEMA, 'wish2pcb_circuit', circuitInstructions, {
          requirement, catalog: catalogForModel(catalog), passives: PASSIVE_HINT, previous: lastCircuit, feedback: errors,
          ...(supplied.length ? { datasheets: supplied } : {}),
          ...(base ? { revision: { request: revision.text, previousRequirement: revision.previousLines ?? [] } } : {}),
        });
        // The record keeps what the model wrote, not the part the Agent fills in for a device it just learned.
        const written = structuredClone(circuit);
        // The editor keeps net names in upper case, so from here on the design spells them that way.
        const sameNet = normaliseNetNames(circuit);
        if (circuit && typeof circuit === 'object') lastCircuit = circuit;
        const validation = validateCircuit(circuit ?? {}, catalog);
        errors = [...sameNet, ...validation.errors];
        if (circuit === null) errors.unshift('上一版没有读到有效的设计输出（不是有效的 JSON，或者响应里没有文本）；只输出一个 JSON 对象。');
        passives = new Map();
        // A device the catalog lacks is looked for once per run. What was learned fills in the part and the circuit
        // is checked again, so the model's next round sees the real pins; what could not be had goes back with the
        // candidates that were considered.
        const needs = [...new Set(validation.missing.map(item => item.need))];
        // A resistor or capacitor written as a device to look for is a way around the basic library and its voltage
        // limits: a real run, told 55 V in, learned a 100 V 1206 capacitor that way and put forty-seven of them in.
        // A plain 2.54 mm pin header asked for as a need is not looked for either: it is sent back to be written to
        // its size (below), and the library would be searched for nothing.
        const isPassive = need => isPassiveNeed(need) || plainHeaderNeed(need);
        // A datasheet the user gave after a need was looked for without one is one more look for that need.
        const unknown = needs.filter(need => !isPassive(need) && (!lookedUp.has(need) || (supplied.length && lookedUp.get(need).status !== 'learned' && !lookedUp.get(need).withDatasheets)));
        if (unknown.length) {
          const outcomes = lookup ? await lookup(unknown, { datasheets: supplied }) : unknown.map(need => ({ need, queries: [], candidates: [], choice: null, onboarding: null, status: 'not_found', reason: '这个入口没有接器件入库。' }));
          for (const outcome of outcomes) lookedUp.set(outcome.need, supplied.length ? { ...outcome, withDatasheets: true } : outcome);
          record({ stage: 'device_learning', attempt, outcomes, ...(supplied.length ? { datasheets: supplied } : {}) });
        }
        const unavailable = [];
        if (validation.missing.length) {
          for (const outcome of needs.filter(need => !isPassive(need)).map(need => lookedUp.get(need))) if (!learning.includes(outcome)) learning.push(outcome);
          for (const { ref, need } of validation.missing) {
            const component = circuit.components.find(item => item.ref === ref);
            const outcome = lookedUp.get(need);
            if (outcome?.status === 'learned' && component) {
              component.part = { ...component.part, supplierPart: outcome.choice.supplierPart, need: null };
              // The need names a device the requirement names too, and this is the part found for it: the part is that
              // device by name from now on, in this run and in later ones. A real run learned a 3296W trimming
              // potentiometer for "电位器" and was then asked to confirm a potentiometer, because the library names the
              // part by its number alone. Only a device the user named by what it is, not by a part number, gives its
              // name this way: a need written for PW2162 had a TPS82130 learned for it, and naming that "PW2162" let a
              // board without PW2162 pass the check for it. A need that is about a chip gives nothing its name: a
              // display driver learned for "MAX7219 数码管驱动" is no display.
              const devices = requirements.functions.map(fn => fn.device).filter(Boolean);
              const isPartNumber = device => /\d/.test(device);
              const named = devices.filter(device => !isPartNumber(device) && mentions(device, need));
              const about = devices.filter(device => isPartNumber(device) && mentions(device, need));
              if (named.length && !about.length && outcome.onboarding?.entryPath) nameLearnedDevice(outcome.onboarding.entryPath, named);
            } else if (plainHeaderNeed(need)) {
              // A need that describes a plain 2.54 mm single-row header is better written to its size: asked for it
              // as a need, the model's search terms turn up the user-contributed entries the library lists first.
              unavailable.push(HEADER_INSTEAD(ref));
            } else if (isPassive(need)) unavailable.push(`${ref}: 电阻和电容请按 kind、value、package 写，Agent 会到器件库里按规格选（基础库和扩展库都可以），不要写成 need。`);
            else unavailable.push(`${ref}: ${notFoundMessage(outcome)}`);
          }
          if (unavailable.length < validation.missing.length) ({ errors } = validateCircuit(circuit, catalog = refreshCatalog()));
        }
        errors.push(...unavailable);
        // A user is asked about a named part only after the Agent has been to the library for it, in this run. A real
        // run asked straight away whether MP4560 could be replaced, and for its datasheet, without one lookup. The
        // needs written on the same pass are looked for first: a real run of an LED lamp wrote its potentiometer as a
        // need and asked about the lamp's supply in the same output, the gate sent it back four times without ever
        // searching, and the design ran out of rounds.
        if (Array.isArray(circuit?.questions) && circuit.questions.length) {
          const known = device => catalog.some(entry => mentions(device, entry.name, entry.description));
          const sought = device => [...lookedUp.values()].some(outcome => mentions(device, outcome.need) || (outcome.candidates ?? []).some(candidate => mentions(device, candidate.manufacturerPart ?? '', candidate.title ?? '')));
          const untried = requirements.functions.map(fn => fn.device).filter(device => device && !known(device) && !sought(device));
          if (untried.length) errors.unshift(`点名器件“${untried.join('、')}”还没有让 Agent 到器件库找过，现在不要问用户：把它写成 need（写确切型号），Agent 会到器件库里找并读数据手册学会它；Agent 回报找不到或学不了之后，再问用户能不能换。也不要向用户要数据手册或器件库资料。`);
          // The Agent never asks for a datasheet: one the user gives is used, one is never asked for. On 2026-12-17
          // the model asked for a link all the same, taking after the onboarder's own question, which it had been shown
          // as the reason a controller could not be learned.
          else if (circuit.questions.some(question => ASKING_FOR_DATASHEET.test(question))) errors.unshift('这些问题在向用户要数据手册。Agent 不向用户要数据手册，用户自己给了才用：去掉这类问题。器件学不了时，只问用户能不能换成别的器件，并给出可行的替代。');
          // A question is about what only the user can decide, in words a user understands. Asked to meet connections
          // nobody had asked for, the designer of a key-and-LED board (2026-12-18) asked the user whether pin names had
          // to match "literally".
          else if (circuit.questions.some(question => AGENT_TALK.test(question))) errors.unshift('这些问题在说 Agent 内部的事（校验器、绑定、按字面匹配、JSON）。提问只用用户看得懂的话，只问用户才能定的事：某个引脚接到哪里由你自己决定，不要问用户；需求没有要求的接法不用去满足。');
          else {
            record({ stage: 'circuit', attempt, output: circuit, errors: [] });
            // Questions are the model's text shown to a user: keep them few and short.
            return { status: 'needs_clarification', missing: ['design_info'], questions: circuit.questions.slice(0, 3).map(question => String(question).slice(0, 300)), circuit, history, learned: learning };
          }
        }
        // A pin header written to its size is chosen from the library the way a resistor is. The part goes among the
        // devices this run knows, as a connector with numbered pins, and the circuit is checked again with it: so a
        // requirement asking for 排针 recognises it, the rule about ground on a connector holds for it, and the EDA
        // gets its real pins.
        if (!errors.length && validation.headers.size) {
          const selection = selectHeadersFromLibrary([...validation.headers].map(([ref, spec]) => ({ ...spec, ref })), { sessionId, executable, invoke });
          // What the model is shown as the previous design keeps the size it wrote for a header, not the number filled in here.
          lastCircuit = structuredClone(circuit);
          for (const [ref, spec] of validation.headers) {
            const chosen = selection.parts.find(part => part.ref === ref && part.status === 'selected');
            if (!chosen) { errors.push(`${ref}: 选不到 ${describeHeader(spec)}。${headerAdvice(spec)}`); continue; }
            catalog = [...catalog.filter(device => device.supplierPart !== chosen.supplierPart), headerEntry(chosen)];
            const component = circuit.components.find(item => item.ref === ref);
            component.part = { ...component.part, supplierPart: chosen.supplierPart, kind: null, value: null, package: null };
            headers.set(ref, { ref, pins: chosen.pins, supplierPart: chosen.supplierPart, name: chosen.name, partClass: chosen.partClass });
          }
          if (!errors.length) ({ errors } = validateCircuit(circuit, catalog));
        }
        if (!errors.length) {
          // A capacitor on an adjustable rail has to take the top of the range.
          const railVoltage = new Map((circuit.power ?? []).map(rail => [rail.net, Math.max(rail.voltageV, ...(Array.isArray(rail.adjustableV) ? rail.adjustableV.filter(Number.isFinite) : []))]));
          for (const [ref, spec] of validation.passives) {
            if (spec.kind !== 'capacitor') continue;
            const touched = circuit.components.find(component => component.ref === ref)?.connections ?? [];
            spec.minVoltageV = CAPACITOR_VOLTAGE_MARGIN * Math.max(0, ...touched.map(connection => railVoltage.get(connection.net) ?? 0));
          }
          // Pin 1 of a polarised capacitor is its positive one in the library's symbols, so it cannot be on the lower of two rails.
          for (const [ref, spec] of validation.passives) {
            if (!spec.polarised) continue;
            const netOf = pin => (circuit.components.find(component => component.ref === ref)?.connections ?? []).find(connection => String(connection.pin) === pin)?.net;
            // The ground is a rail at zero as far as polarity goes.
            const voltageOf = net => (net != null && /^gnd$/i.test(net) ? 0 : railVoltage.get(net));
            const [plus, minus] = [netOf('1'), netOf('2')].map(voltageOf);
            if (plus !== undefined && minus !== undefined && plus < minus) errors.push(`${ref}: 极性电容接反了。它的 1 脚是正极，现在接在 ${plus} V 的 ${netOf('1')} 上，2 脚接在 ${minus} V 的 ${netOf('2')} 上；把两只引脚对调。`);
          }
          if (!errors.length) {
            const specs = [...new Map([...validation.passives].map(([ref, spec]) => [JSON.stringify([spec.kind, spec.ohms, spec.pF, spec.package, spec.minVoltageV ?? null]), { ...spec, ref }])).values()];
            const selection = specs.length ? selectPassivesFromLibrary(specs, { sessionId, executable, invoke }) : { parts: [] };
            for (const [ref, spec] of validation.passives) {
              const chosen = selection.parts.find(part => part.kind === spec.kind && part.ohms === spec.ohms && part.pF === spec.pF && part.package === spec.package && part.minVoltageV === spec.minVoltageV && part.status === 'selected');
              if (chosen) passives.set(ref, { ...spec, supplierPart: chosen.supplierPart, name: chosen.name, partClass: chosen.partClass });
              else errors.push(`${ref}: 选不到 ${describePassive(spec)} 的无源器件。${unavailableAdvice(spec)}`);
            }
          }
        }
        if (!errors.length) {
          requirementCheck = checkRequirements(requirements, { netlist: designNetlist(circuit), devices: deviceMap(circuit, catalog, passives), bindings: circuit.bindings, rails: circuit.power });
          for (const check of requirementCheck.checks) {
            if (check.ok) continue;
            errors.push(`需求“${check.text}”没有满足：${check.evidence}。`);
            // A function that names a device can only be met by one the Agent knows to be that. The library names a
            // header by its number (PZ254-1-05-Z-8.5), and the designer had no way to tell which of the devices it was
            // given carry the name: on 2026-12-17 a charger board was refused five rounds long over a header that was
            // one. So it is told which devices carry the name, or that none of them does.
            const named = requirements.functions[Number(/functions\[(\d+)\]/.exec(check.id)?.[1])]?.device;
            if (!named || !/名称与“/.test(check.evidence)) continue;
            const carrying = catalog.filter(device => mentions(named, device.name, device.description));
            errors.push(carrying.length
              ? `可用器件里名称对得上“${named}”的有：${carrying.slice(0, 6).map(device => `${device.supplierPart}（${String(device.description ?? device.name).slice(0, 70)}，${device.pins?.length ?? '?'} 个引脚）`).join('；')}。请用它们实现这条功能；都不合适时把它写成 need（写清要什么），Agent 会到器件库里再找一个，学会的器件带着“${named}”这个名称。`
              : `可用器件里没有名称对得上“${named}”的器件。请把这条功能写成 need（写清要什么，如“2.54 mm 单排 4P 直插排针”），Agent 会到器件库里找一个学会，学会的器件带着“${named}”这个名称；不要用别的器件代替。`);
          }
        }
        if (base && !errors.length) {
          // What the revision actually changed has to stay inside what the model said it would change.
          changePlan = diffDesigns({ netlist: compileExpectedNetlist(base.designPlan), parts: partsOf(base.designPlan) },
            { netlist: designNetlist(circuit), parts: Object.fromEntries(circuit.components.map(component => [component.ref, passives.get(component.ref)?.supplierPart ?? component.part.supplierPart])) });
          declaredChanges = circuit.changes;
          errors.push(...scopeErrors({ ...changePlan, placement: null }, declaredChanges));
        }
        // Only when everything else stands is the library asked what symbols the circuit's parts have, to see whether
        // any of them is made of several sub-parts with wires on the others: that is refused here, where the model can
        // still take the wires off, and not after three attempts at writing the sheet.
        if (!errors.length) {
          const key = [...new Set(circuit.components.map(component => passives.get(component.ref)?.supplierPart ?? component.part.supplierPart))].join();
          if (key !== geometryKey) { geometry = readGeometry(key.split(',').filter(Boolean)); geometryKey = key; }
          errors.push(...otherUnitsWired(circuit, passives, geometry));
        }
        history.push({ stage: 'circuit', attempt, errors });
        record({ stage: 'circuit', attempt, output: written, errors });
        if (!errors.length) { circuitStatus = 'planned'; break; }
      }
      if (circuitStatus !== 'planned') return { status: 'design_failed', stage: 'circuit', circuit, errors, history, learned: learning };
    }

    // Layout: real library footprints, then design and validate until the geometry passes.
    const parts = [...new Set(circuit.components.map(component => passives.get(component.ref)?.supplierPart ?? component.part.supplierPart))];
    // Read already when the circuit passed its checks, unless the circuit was kept from an earlier attempt.
    const footprints = geometry ?? readGeometry(parts);
    // A pin header chosen by size in an earlier attempt of this run, whose circuit was kept.
    for (const header of previous?.headers ?? []) headers.set(header.ref, header);
    const byPart = new Map(footprints.map(device => [device.partNumber, device]));
    const context = circuit.components.map(component => {
      const device = byPart.get(passives.get(component.ref)?.supplierPart ?? component.part.supplierPart);
      const x = Math.max(0, ...(device?.footprintPads ?? []).map(pad => Math.abs(pad.x) + pad.width / 2));
      const y = Math.max(0, ...(device?.footprintPads ?? []).map(pad => Math.abs(pad.y) + pad.height / 2));
      const antenna = catalog.find(entry => entry.supplierPart === device?.partNumber)?.antenna;
      return { ref: component.ref, part: passives.get(component.ref)?.name ?? device?.name, pads: device?.footprintPads?.length ?? 0, halfX: Math.round(x), halfY: Math.round(y), ...(antenna ? { antenna: `焊盘 ${antenna.pads.join('、')} 是天线端，旋转 0° 时朝 +Y` } : {}) };
    });
    let layout; let antenna; let layoutStatus = 'design_failed';
    // What has to sit next to what, told to the model before it places a part and checked against what it placed.
    const proximity = proximityOf(circuit, catalog, passives);
    errors = feedback?.stage === 'layout' ? [...feedback.errors] : [];
    let lastLayout = base?.layout ?? previous?.layout ?? null;
    // Relations the layout that was taken does not meet, said in the result.
    let unmet = [];
    for (let attempt = 1; attempt <= maxRounds; attempt += 1) {
      layout = await ask(LAYOUT_SCHEMA, 'wish2pcb_layout', base ? REVISION_LAYOUT_INSTRUCTIONS : LAYOUT_INSTRUCTIONS, { components: context, proximity, previous: lastLayout, feedback: errors, ...(base ? { revision: { request: revision.text } } : {}) });
      if (layout && typeof layout === 'object') lastLayout = layout;
      let breaches;
      ({ errors, antenna, proximity: breaches } = validateLayout(layout ?? {}, circuit, footprints, catalog, passives));
      if (layout === null) errors.unshift('上一版没有读到有效的设计输出（不是有效的 JSON，或者响应里没有文本）；只输出一个 JSON 对象。');
      // Neither the Agent's own relations nor the model's own word is worth losing a board over once the model has
      // had its rounds. From the third round on, pairs the model declared itself are let through unmet, and in the
      // last round every relation is: a run of 2026-12-17 spent all five on its own "these two connectors apart".
      unmet = breaches.length && breaches.length === errors.length && (attempt === maxRounds || (attempt >= LENIENT_FROM_ROUND && breaches.every(issue => issue.declared))) ? breaches.map(issue => issue.message) : [];
      if (unmet.length) errors = [];
      history.push({ stage: 'layout', attempt, errors });
      record({ stage: 'layout', attempt, output: layout, errors, ...(unmet.length ? { unmet } : {}) });
      if (!errors.length) { layoutStatus = 'planned'; break; }
    }
    if (layoutStatus !== 'planned') return { status: 'design_failed', stage: 'layout', circuit, layout, errors, history, learned: learning };

    // Drawing the symbols on the sheet is the Agent's own work; when they do not fit, the run says so here.
    // A revision leaves the symbols it did not touch where the previous version had them.
    let designPlan;
    try {
      designPlan = toDesignIr(circuit, { passives, layout, footprints, antenna, summary: circuit.summary, bindings: circuit.bindings, fixed: base ? Object.fromEntries(base.designPlan.components.map(component => [component.ref, component.placement])) : {} });
    } catch (error) {
      return { status: 'design_failed', stage: 'schematic', circuit, layout, errors: [error.message], history, learned: learning };
    }
    const ir = validateDesignIr(designPlan);
    if (ir.status !== 'ready') return { status: 'design_failed', stage: 'design_ir', circuit, layout, errors: ir.errors, history, learned: learning };
    if (base) {
      changePlan.placement = diffPlacement(base.designPlan, designPlan);
      if (!changePlan.touchedRefs.length && !changePlan.touchedNets.length && !changePlan.placement.moved.length && !changePlan.placement.outlineChanged) {
        return { status: 'design_failed', stage: 'revision', circuit, layout, changePlan, errors: ['新设计和上一版完全一样，修改要求没有落实。'], history, learned: learning };
      }
    }
    // Devices the Agent learned but nobody reviewed yet are marked as such in the result.
    const audited = new Set(auditedCatalog().map(device => device.supplierPart));
    const reviewed = new Set(REVIEWED_ENTRIES.map(device => device.supplierPart));
    const catalogUsed = [...new Set(circuit.components.filter(component => component.part.supplierPart).map(component => component.part.supplierPart))];
    return {
      status: 'planned',
      designPlan,
      // The requirement the design was made to meet: the parsed one, unless the user's answers let go of a named device.
      requirement: requirements,
      design: {
        summary: circuit.summary,
        history,
        passives: [...passives].map(([ref, part]) => ({ ref, ...part })),
        // The headers of the last version that this one kept are said too, unless the model wrote them to their size again.
        headers: [...headers.values(), ...(base?.headers ?? []).filter(header => !headers.has(header.ref) && circuit.components.some(component => component.ref === header.ref))],
        catalogUsed,
        unaudited: catalogUsed.filter(part => !audited.has(part) && !reviewed.has(part)),
        // Learned with no datasheet to check against: said to the user.
        unverified: catalogUsed.filter(part => catalog.some(device => device.supplierPart === part && device.unverified)),
        bindings: circuit.bindings,
        devices: deviceMap(circuit, catalog, passives),
        rails: circuit.power ?? [],
        requirementChecks: requirementCheck,
        circuit,
        layout,
        // What has to sit next to what, and was let through unmet in the end.
        unmetProximity: unmet,
        // A revision only: what changed against the delivered board, and what the model said it would change.
        changePlan,
        declaredChanges,
        learned: learning,
      },
    };
  };
}

module.exports = { ASKING_FOR_DATASHEET, PASSIVE_NEED, isPassiveNeed, REPLACED_INSTRUCTIONS, REPLACED_SCHEMA, auditedCatalog, createDesigner, learnedCatalog, otherUnitsWired, proximityOf, schematicLayout, straightenPlacement, validateCircuit, withAuditedFirst };
