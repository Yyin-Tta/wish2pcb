'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ACTION_CONTRACTS, createEdaActions } = require('./eda-actions');
const { createResponsesParser, uploadForRecognition } = require('./openai-responses');
const { createEdaRun, runPreflight, sha256 } = require('./eda-run');
const { withClarifications } = require('./agent');

const REPO_ROOT = path.resolve(__dirname, '..');
const isLcsc = value => typeof value === 'string' && /^C\d+$/.test(value);
const isPdf = bytes => bytes.length > 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-';
const MAX_DATASHEET_BYTES = 40 * 1024 * 1024;
const BROWSER_HEADERS = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36' };
// What a shop's page links besides the datasheet: its ISO certificate, a test report, a declaration. None is a
// datasheet, and reading one costs a call to the model before the check on the document's own words refuses it
// (on 2026-12-17 a controller's lookup read a shop's ISO certificate as its datasheet).
const NOT_A_DATASHEET = /certificat|iso[-_]?\d|rohs|compliance|declaration|test[-_]?report|[-_]report/i;
const fileOf = link => { try { return decodeURIComponent(String(link).split('/').pop() ?? ''); } catch { return String(link); } };

const ONBOARDING_CONTRACTS = Object.freeze({
  doctor: ACTION_CONTRACTS.doctor,
  queryMode: ACTION_CONTRACTS.queryMode,
  listSessions: ACTION_CONTRACTS.listSessions,
  resolveLibraryDevice: Object.freeze({
    surface: 'editor',
    writesEda: false,
    script: path.join(REPO_ROOT, 'scripts', 'eda', 'resolve-library-device.js'),
    timeoutMs: 135000,
    preconditions: ['selectedSession.alive'],
    validateInput(input) {
      if (!input || (!isLcsc(input.lcsc) && !(typeof input.query === 'string' && input.query.trim()))) {
        throw new TypeError('resolveLibraryDevice requires args.lcsc (C-number) or args.query.');
      }
    },
    validateOutput(value) {
      if (value?.readOnly !== true || !Array.isArray(value.devices)) throw new Error('resolveLibraryDevice returned no device list.');
    },
  }),
});

const DATASHEET_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['documentTitle', 'manufacturerPart', 'category', 'pins', 'supplyV', 'peakCurrentMA', 'outputCurrent', 'feedback', 'interfaces', 'facts'],
  properties: {
    documentTitle: { type: 'string' },
    manufacturerPart: { type: ['string', 'null'] },
    // What the part is tells the Agent which pins may carry power out of it and which parts are looked through.
    category: { type: 'string', enum: ['power_supply', 'charger', 'load', 'connector', 'inductor', 'diode', 'other'] },
    pins: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['number', 'name', 'kind', 'function'], properties: {
      number: { type: 'string' }, name: { type: 'string' },
      // `battery` is the negative terminal of a cell on a protection chip with its own switch: not the ground of the board.
      kind: { type: 'string', enum: ['power', 'ground', 'input', 'output', 'io', 'nc', 'other', 'battery'] },
      function: { type: 'string' },
    } } },
    supplyV: { type: ['object', 'null'], additionalProperties: false, required: ['min', 'max'], properties: { min: { type: 'number' }, max: { type: 'number' } } },
    peakCurrentMA: { type: ['number', 'null'] },
    // What the part can deliver to a rail, the number a current the user asked for is checked against.
    outputCurrent: { type: ['object', 'null'], additionalProperties: false, required: ['milliamps', 'topic', 'source'], properties: { milliamps: { type: ['number', 'null'] }, topic: { type: 'string' }, source: { type: 'string' } } },
    // How a pin sets the output voltage, for the divider on it to be checked against the rail: the reference voltage the
    // datasheet gives that pin, and whether the output is the usual VREF x (1 + Rtop / Rbottom).
    feedback: { type: ['object', 'null'], additionalProperties: false, required: ['pin', 'referenceV', 'byDivider'], properties: {
      pin: { type: 'string' }, referenceV: { type: 'number' }, byDivider: { type: 'boolean' }, note: { type: 'string' },
    } },
    interfaces: { type: 'array', items: { type: 'string' } },
    facts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['topic', 'value', 'source'], properties: { topic: { type: 'string' }, value: { type: 'string' }, source: { type: 'string' } } } },
  },
};

const DATASHEET_INSTRUCTIONS = [
  '你是 wish2pcb 的器件知识提取器。附件是器件数据手册，另一段输入 JSON 里的 librarySymbolPins 是器件库符号的引脚编号和名称，只用于核对，提取一律以数据手册为准。',
  '按 JSON Schema 输出：documentTitle；manufacturerPart；category：power_supply（稳压器、DC-DC 等给电路供电的器件）、charger（充电 IC）、load（自身耗电的器件，如 MCU、传感器、接口芯片、LED）、connector（连接器、排针、插座）、inductor（电感、磁珠）、diode（二极管：整流、稳压、肖特基、开关二极管；发光二极管归 load）、other；pins：引脚定义表中每个引脚一条，number 为引脚编号，表中的范围（如 36-53）必须逐个展开，name 为引脚名，kind 为 power/ground/input/output/io/nc/other/battery，function 为一句话功能；power 只用于器件自身的供电输入引脚（VIN、VCC、VDD 这类），经电容接到开关节点的自举引脚（BST、BOOT、VBST 这类）记 other；ground 只用于接整块板子的地的引脚；带内置开关管的电池保护 IC 上，接电芯负极的 GND 脚记 battery（它经芯片内部的开关管才连到地，不是板子的地），对外的负极（VM、P−、PACK− 这类）才是板子的地，记 ground；电池保护 IC 归 other，它不是电源，过流检测电流不是它能输出的电流，outputCurrent 填 null；数据手册在引脚表之外单独描述的中心焊盘、散热焊盘（die pad、center pad、exposed pad）也要作为一条引脚输出，编号以 librarySymbolPins 为准；supplyV：数据手册给出的工作或推荐供电电压范围；peakCurrentMA：数据手册明确给出的峰值电流，没有就填 null；outputCurrent：这个器件能向外提供的最大连续电流，稳压器和 DC-DC 是输出电流、充电 IC 是充电电流，单位 mA，topic 用简短的中文写这个数的叫法（如“输出电流”“充电电流”），source 注明章节或表号；器件不是电源类器件（负载、连接器、电感、二极管），或者数据手册没有给出这个数时 outputCurrent 整个填 null；feedback：这个器件靠一个引脚上的电压设定输出电压时（FB、VFB、VSENSE、FEEDBACK、ADJ 这类引脚）填 { pin, referenceV, byDivider, note }：pin 是这个引脚的编号，referenceV 是数据手册电气特性表里这个引脚被稳压到的基准电压（V，典型值），只填这个引脚的电压，不填使能、欠压锁定这类别的引脚的阈值；输出电压 = referenceV ×（1 + 输出端到这个引脚的电阻 ÷ 这个引脚到地的电阻）时 byDivider 为 true，不按这个公式时（一只电阻设定、内部分压、引脚直接接输出）byDivider 为 false，note 里写数据手册给的公式；没有这样的引脚、或数据手册没有给出基准电压时 feedback 填 null；interfaces：器件支持的通信接口；facts：对电路设计有用的事实（去耦、复位或使能电路、上电时序、启动配置、焊盘或布局要求等），每条注明章节或表号。',
  '只依据文档内容，不要用常识补充；文档没有的信息填 null 或空数组。只输出 JSON。',
].join('\n');

// A PDF goes to the provider for layout recognition through uploadForRecognition (the model adapter), which also
// hands a datasheet to a spare service that way; local pdftotext is the fallback when the provider has no file API.
function pdftotext(pdfPath) {
  const child = spawnSync('pdftotext', ['-layout', pdfPath, '-'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  return child.status === 0 && child.stdout.length > 200 ? child.stdout : null;
}

// The datasheet as the message part that holds a file: an uploaded file by its id, or the PDF itself when nothing was uploaded.
const filePart = (pdf, fileId) => ({ type: 'input_file', ...(fileId ? { file_id: fileId } : { file_data: `data:application/pdf;base64,${pdf.toString('base64')}`, filename: 'datasheet.pdf' }) });

async function extractKnowledge({ pdf, pdfPath, symbolPins, apiKey, model, baseUrl, fetchImpl, timeoutMs, api = process.env.OPENAI_API ?? 'responses', thinking = process.env.OPENAI_THINKING ?? null }) {
  const ask = JSON.stringify({ note: 'librarySymbolPins 是器件库符号的引脚编号和名称，只用于核对。', librarySymbolPins: symbolPins });
  const parser = { apiKey, model, baseUrl, fetchImpl, timeoutMs, api, thinking, schema: DATASHEET_SCHEMA, schemaName: 'device_knowledge', instructions: DATASHEET_INSTRUCTIONS };
  let method = 'provider-file-recognition';
  let input;
  let fileId = null;
  if (api === 'chat') {
    // A chat-completions service takes the datasheet itself in the message. Asked on 2026-12-11, the GLM service read
    // a datasheet PDF from a data URL, had no working file upload, and no /responses route at all.
    method = 'provider-file-in-message';
    input = () => [{ role: 'user', content: [filePart(pdf, null), { type: 'input_text', text: ask }] }];
  } else try {
    fileId = (await uploadForRecognition({ pdf, baseUrl, apiKey, fetchImpl })).fileId;
    input = () => [{ role: 'user', content: [filePart(pdf, fileId), { type: 'input_text', text: ask }] }];
  } catch (error) {
    const text = pdftotext(pdfPath);
    if (!text) throw new Error(`${error.message}；本机也没有可用的 pdftotext`);
    method = 'pdftotext';
    input = () => `${ask}\n\ndatasheetText:\n${text.slice(0, 300000)}`;
  }
  // A number two pins share is no pin number: a real extraction (2026-12-11) numbered all sixteen pins of a CD4511
  // "name", and the entry passed the cross-check through its alias rule. The model is asked again once, then refused.
  const repeatedNumbers = pins => [...new Set((pins ?? []).map(pin => String(pin.number)).filter((number, index, all) => all.indexOf(number) !== index))];
  let parsed = await createResponsesParser({ ...parser, input })('');
  let repeated = repeatedNumbers(parsed.requirements?.pins);
  if (repeated.length) {
    parsed = await createResponsesParser({ ...parser, input, instructions: `${DATASHEET_INSTRUCTIONS}\n上一次输出没有通过确定性校验：引脚编号重复（${repeated.join('、')}）；number 必须是数据手册里每个引脚自己的编号（如 1、2、3，或 A1、EPAD 这样的焊盘号），每个引脚都不相同。请修正后重新输出，仍然只输出 JSON。` })('');
    repeated = repeatedNumbers(parsed.requirements?.pins);
  }
  if (repeated.length) throw new Error(`数据手册提取出的引脚编号重复（${repeated.join('、')}），Agent 不能用它做器件知识`);
  // The service that answered may be a spare the adapter uploaded the datasheet to.
  if (parsed.model.fileBy === 'upload') method = 'provider-file-recognition';
  return { knowledge: parsed.requirements, model: parsed.model, method, fileId };
}

// The library lists a named part and gives no datasheet for it: XL6009 (C2961880, C15831) on 2026-12-17, its symbol
// carrying GND, EN, SW, VIN, FB and EP. The model then writes what it knows of the part around those pins. The
// documentTitle of the datasheet schema is left out: there is no document.
// The documentTitle of the datasheet schema is left out: there is no document. Neither is the feedback reference: with
// no datasheet to read it from, it would be the model's memory, and a wrong one would refuse sound dividers.
const SYMBOL_SCHEMA = { ...DATASHEET_SCHEMA, required: DATASHEET_SCHEMA.required.filter(name => !['documentTitle', 'feedback'].includes(name)), properties: Object.fromEntries(Object.entries(DATASHEET_SCHEMA.properties).filter(([name]) => !['documentTitle', 'feedback'].includes(name))) };

const SYMBOL_INSTRUCTIONS = [
  '你是 wish2pcb 的器件知识整理器。器件库里有这个器件，但没有给它的数据手册链接，见 input.part。input.librarySymbolPins 是库里符号的引脚编号和名称。请用你对这个型号的了解，为它写出器件知识；引脚只有库里符号上的这些，不要补充。',
  '按 JSON Schema 输出：manufacturerPart；category：power_supply（稳压器、DC-DC 等给电路供电的器件）、charger（充电 IC）、load（自身耗电的器件，如 MCU、传感器、接口芯片、LED）、connector（连接器、排针、插座）、inductor（电感、磁珠）、diode（二极管；发光二极管归 load）、other；pins：librarySymbolPins 里的每个引脚恰好一条，number 和 name 照抄库里的，kind 为 power/ground/input/output/io/nc/other，function 一句话说明它的作用；拿不准的引脚 kind 填 other，并在 function 里写明“不确定”。supplyV：这个型号的工作供电电压范围；peakCurrentMA：没有把握填 null；outputCurrent：稳压器和 DC-DC 是它能向外提供的最大连续电流（mA），负载、连接器、电感、二极管或没有把握时整个填 null；interfaces：器件支持的通信接口；facts：对设计外围电路有用的事实（去耦、外围元件的取值、使能、上电时序、布局要求等），每条的 source 写“模型知识”。',
  '这些内容出自你的记忆，没有数据手册可对：没有把握的数值填 null，不要编造。只输出 JSON。',
].join('\n');

/** What the model knows of a part, written around the pins its library symbol carries. */
async function knowledgeFromSymbol({ part, symbolPins, apiKey, model, baseUrl, fetchImpl, timeoutMs, api = process.env.OPENAI_API ?? 'responses', thinking = process.env.OPENAI_THINKING ?? null, instructions = SYMBOL_INSTRUCTIONS }) {
  const parsed = await createResponsesParser({
    apiKey, model, baseUrl, fetchImpl, timeoutMs, api, thinking, schema: SYMBOL_SCHEMA, schemaName: 'device_knowledge_from_symbol', instructions,
    input: () => JSON.stringify({ part, librarySymbolPins: (symbolPins ?? []).map(pin => ({ number: String(pin.pinNumber), name: pin.pinName })) }),
  })(null);
  return { knowledge: parsed.requirements, model: parsed.model };
}

/** Knowledge written around a library symbol carries each of its pins once, and no other. */
function crossCheckSymbolPins(writtenPins, symbolPins) {
  const written = (writtenPins ?? []).map(pin => String(pin.number));
  const library = [...new Set((symbolPins ?? []).map(pin => String(pin.pinNumber)))];
  return {
    libraryPinCount: library.length,
    writtenPinCount: written.length,
    missing: library.filter(number => !written.includes(number)).sort(),
    extra: [...new Set(written.filter(number => !library.includes(number)))].sort(),
    repeated: [...new Set(written.filter((number, index) => written.indexOf(number) !== index))],
    source: 'library-symbol',
  };
}
const symbolPinsAgree = check => check.missing.length === 0 && check.extra.length === 0 && check.repeated.length === 0;
// What is wrong with pins written around a symbol, in words.
const symbolProblems = check => [
  ...(check.missing.length ? [`库里有的引脚没有写：${check.missing.join('、')}`] : []),
  ...(check.extra.length ? [`写了库里没有的引脚：${check.extra.join('、')}`] : []),
  ...(check.repeated.length ? [`引脚编号重复：${check.repeated.join('、')}`] : []),
].join('；');

/** Ask once about exactly the pins missing from the first extraction (datasheets often describe the die pad apart from the pin table). */
async function reconcilePins({ fileId, pdf, pins, apiKey, model, baseUrl, fetchImpl, timeoutMs, api = process.env.OPENAI_API ?? 'responses', thinking = process.env.OPENAI_THINKING ?? null }) {
  const parsed = await createResponsesParser({
    apiKey, model, baseUrl, fetchImpl, timeoutMs, api, thinking,
    schema: { type: 'object', additionalProperties: false, required: ['pins'], properties: { pins: { type: 'array', items: DATASHEET_SCHEMA.properties.pins.items } } },
    schemaName: 'device_pins_reconcile',
    instructions: '附件是器件数据手册。只针对输入列出的引脚编号作答：数据手册确实描述了该焊盘时，输出它的 number、name、kind、function；否则不输出该编号。不要输出其他引脚，不要用常识补充。只输出 JSON。',
    input: () => [{ role: 'user', content: [filePart(pdf, fileId), { type: 'input_text', text: JSON.stringify({ missingFromExtraction: pins, note: '这些引脚在器件库符号里存在，但上一次没有从数据手册引脚表里提取到；数据手册常把中心焊盘或散热焊盘单独描述。' }) }] }],
  })('');
  return (parsed.requirements?.pins ?? []).filter(pin => pins.some(item => item.number === String(pin.number)));
}

/** Download the datasheet PDF behind a URL (the library link is an HTML page that embeds the PDF) or read a local file. */
async function loadDatasheet(source, fetchImpl = fetch) {
  if (!/^https?:\/\//i.test(source)) {
    const bytes = fs.readFileSync(source);
    if (!isPdf(bytes)) throw new Error(`${source} 不是 PDF 文件`);
    return { url: path.resolve(source), bytes, sha256: sha256(bytes) };
  }
  const get = async target => {
    const response = await fetchImpl(target, { headers: BROWSER_HEADERS, redirect: 'follow', signal: AbortSignal.timeout(60000) });
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    // A datasheet is a few megabytes. The body of whatever answers is read whole, to find the PDF it links to.
    if (bytes.length > MAX_DATASHEET_BYTES) throw new Error(`文件有 ${Math.round(bytes.length / 1e6)} MB，不是数据手册`);
    return { response, bytes };
  };
  const page = await get(source);
  let { bytes } = page;
  let url = source;
  if (!isPdf(bytes)) {
    const html = bytes.toString('utf8');
    const framed = html.match(/<iframe[^>]+src=["']([^"']+?)["']/i)?.[1]?.split('#')[0].replace(/&amp;/g, '&');
    // Pages on the web link their PDF by a path of their own as often as by a full address.
    const linked = [...html.matchAll(/(?:href|src)=["']([^"'#]+?\.pdf(?:\?[^"']*)?)["']/gi)].map(match => match[1].replace(/&amp;/g, '&'));
    const absolute = link => { try { return new URL(link, page.response.url || source).href; } catch { return null; } };
    const links = [...new Set([framed, ...linked].filter(Boolean).map(absolute).filter(Boolean))].filter(link => !NOT_A_DATASHEET.test(fileOf(link)));
    for (const link of links.slice(0, 3)) {
      ({ bytes } = await get(link));
      url = link;
      if (isPdf(bytes)) break;
    }
  }
  if (!isPdf(bytes)) throw new Error(`页面里没有找到 PDF`);
  return { url, bytes, sha256: sha256(bytes) };
}

/**
 * The datasheet page now and then comes back without its PDF: a real run was refused PT4115B89E's datasheet at
 * one address and got it from the same address a few minutes later. A page with no PDF is asked for twice more.
 */
async function fetchDatasheet(source, fetchImpl = fetch, pause = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  if (/^https?:\/\//i.test(source)) {
    for (let attempt = 0; ; attempt += 1) {
      try { return await loadDatasheet(source, fetchImpl); } catch (error) {
        if (attempt >= 2 || !/页面里没有找到 PDF/.test(error.message)) throw error;
        await pause(2000);
      }
    }
  }
  return loadDatasheet(source, fetchImpl);
}

const normalizePart = value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
/** Pick the one library device the request names; anything ambiguous is the user's choice. */
function chooseDevice(devices, { lcsc, query }) {
  if (lcsc) return devices.find(device => device.supplierPart === lcsc) ?? null;
  const wanted = normalizePart(query);
  const exact = devices.filter(device => normalizePart(device.manufacturerPart) === wanted);
  if (exact.length === 1) return exact[0];
  const prefixed = devices.filter(device => normalizePart(device.manufacturerPart).startsWith(wanted));
  return prefixed.length === 1 ? prefixed[0] : null;
}

/** The part number the library knows a device by, without the catalogue number many a title carries (XL6009_C15831). */
const partNumberOf = device => String(device.manufacturerPart ?? device.title ?? '').replace(/_C\d+\s*$/i, '').trim();

/**
 * Whether a document says it is the datasheet of this part: the part number it names or its title carries the part's
 * own, or the part's own carries it (the library lists XL6009E1, the document is the XL6009 family's). Judged by the
 * manufacturer's part number alone: many a library title is a kind of part ("CONNECTOR"), not a number.
 */
function describesPart(knowledge, device) {
  const words = text => String(text ?? '').toUpperCase().match(/[A-Z0-9]+/g) ?? [];
  const wanted = words(device.manufacturerPart);
  if (!wanted.length) return true;
  return [knowledge?.manufacturerPart, knowledge?.documentTitle].some(text => words(text).some(word => word.length >= 4 && (wanted.includes(word) || wanted.some(number => number.includes(word)))));
}

// Die, center, exposed, and thermal pads are the same pad under different datasheet wording.
const normalizePinName = value => {
  const text = String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^IO(?=\d)/, 'GPIO');
  return /^(DIEPAD|EPAD|PAD|DIE|.*THERMAL.*|.*EXPOSED.*|CENTERPAD|CENTREPAD)$/.test(text) ? 'EPAD' : text;
};
function similarity(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return 1 - previous[b.length] / Math.max(a.length, b.length, 1);
}
// The functions a pin has, as a library or a datasheet lists them: "SDA_/P5.5", "P3.2/SCLK/SCL".
const functionsOf = name => [...new Set(String(name ?? '').split(/[\/,，、;；|\s]+/).map(normalizePinName).filter(Boolean))];
const samePinName = (left, right) => {
  const a = normalizePinName(left);
  const b = normalizePinName(right);
  if (a === b || a.includes(b) || b.includes(a) || similarity(a, b) >= 0.75) return true;
  // A pin with several functions is named by some of them in the library's symbol and by others, or by more of them,
  // in the datasheet: the third pin of an STC8G1K08 is "SDA_/P5.5" there and "SDA_2/SS/TxD_3/T0CLKO/T1/INT3/P5.5" in
  // its maker's datasheet. On 2026-12-17 the pin numbers all lined up and the names were held apart, so a controller
  // the Agent had just read from the maker's own document could not be used. So the shorter list is looked for among
  // the longer one's functions, and where neither list covers the other, for one function named alike in both; a
  // bare "IO" is no such thing.
  const [one, two] = [functionsOf(left), functionsOf(right)];
  const [short, long] = one.length <= two.length ? [one, two] : [two, one];
  if (short.length > 1 && long.length > short.length && short.every(token => long.some(other => token === other || similarity(token, other) >= 0.75))) return true;
  return short.some(token => token.length >= 3 && long.includes(token));
};

/** The datasheet pins must line up with the library symbol: same numbers and recognisably the same names. */
function crossCheckPins(extractedPins, symbolPins, footprintPads = []) {
  const extracted = new Map((extractedPins ?? []).map(pin => [String(pin.number), pin]));
  const library = new Map((symbolPins ?? []).map(pin => [String(pin.pinNumber), pin]));
  const numbers = [...new Set([...extracted.keys(), ...library.keys()])];
  const missingInDatasheet = numbers.filter(number => !extracted.has(number)).sort();
  // One pad can be described twice, e.g. as "EPAD" and as pad 49. An extra datasheet entry is an alias of the
  // library pin with the same name, or (for a die or thermal pad) of the one pad number the footprint repeats.
  const padCounts = new Map();
  for (const pad of footprintPads) padCounts.set(String(pad.padNumber), (padCounts.get(String(pad.padNumber)) ?? 0) + 1);
  const repeated = [...padCounts].filter(([, count]) => count > 1).map(([number]) => number);
  const libraryNumberFor = pin => {
    const name = normalizePinName(pin.name);
    const sameName = [...library.values()].filter(item => normalizePinName(item.pinName) === name);
    if (sameName.length === 1) return sameName[0].pinNumber;
    return name === 'EPAD' && repeated.length === 1 && library.has(repeated[0]) ? repeated[0] : null;
  };
  const extraInDatasheet = numbers.filter(number => extracted.has(number) && !library.has(number));
  const aliases = extraInDatasheet.map(number => ({ datasheet: number, library: libraryNumberFor(extracted.get(number)) })).filter(alias => alias.library);
  // A pin the datasheet connects to nothing need not be on the symbol: a 16-pin USB-C receptacle's datasheet lists
  // the positions its symbol does not have, and a fuller second extraction of that part was refused for them.
  const unconnected = pin => pin?.kind === 'nc' || normalizePinName(pin?.name ?? '') === 'NC';
  const extra = extraInDatasheet.filter(number => !aliases.some(alias => alias.datasheet === number));
  const missingInLibrary = extra.filter(number => !unconnected(extracted.get(number))).sort();
  const unconnectedOnlyInDatasheet = extra.filter(number => unconnected(extracted.get(number))).sort();
  // A symbol that names a pin only by its number ("9" for the exposed pad of MP4560) gives no name to compare, so
  // the datasheet's name stands. Counting that as a mismatch made a common part impossible to learn.
  const unnamedInLibrary = numbers.filter(number => library.has(number) && normalizePinName(library.get(number).pinName) === String(number)).sort();
  const nameMismatches = numbers.filter(number => extracted.has(number) && library.has(number) && !unnamedInLibrary.includes(number) && !samePinName(extracted.get(number).name, library.get(number).pinName))
    .sort().map(number => ({ number, datasheet: extracted.get(number).name, library: library.get(number).pinName }));
  return {
    datasheetPinCount: extracted.size,
    libraryPinCount: library.size,
    missingInDatasheet,
    missingInLibrary,
    unconnectedOnlyInDatasheet,
    aliases,
    unnamedInLibrary,
    nameMismatches,
    status: missingInDatasheet.length || missingInLibrary.length ? 'mismatch' : nameMismatches.length ? 'partial' : 'match',
  };
}

/** An entry already stored for a part, or null when there is none that can be read. */
const readEntry = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

const brief = device => ({ supplierPart: device.supplierPart, title: device.title, manufacturer: device.manufacturer, manufacturerPart: device.manufacturerPart, pinCount: device.symbolPins?.length ?? 0, padCount: device.footprintPads?.length ?? 0 });

/**
 * Teach the Agent a device it does not know: resolve it in the EDA library (read-only), fetch its datasheet,
 * extract knowledge with the model, cross-check against the library symbol, and save the entry.
 * Nothing is written to the EDA. The entry goes to the local knowledge directory as "auto" (not audited).
 */
function createDeviceOnboarder({
  sessionId,
  executable = process.env.LCEDA_PRO_BIN || 'lceda-pro',
  outputRoot = path.join(REPO_ROOT, 'out', 'device-runs'),
  learnedDirectory = path.join(REPO_ROOT, 'devices.local'),
  invoke = spawnSync,
  fetchImpl = fetch,
  apiKey = process.env.OPENAI_API_KEY,
  model = process.env.OPENAI_MODEL,
  baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
  timeoutMs = 300000,
  api = process.env.OPENAI_API ?? 'responses',
  thinking = process.env.OPENAI_THINKING ?? null,
  datasheetPause,
  now = () => new Date(),
} = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    throw new TypeError('sessionId is required; select an alive lceda-pro session explicitly.');
  }
  const contracts = ONBOARDING_CONTRACTS;
  const actions = createEdaActions({ sessionId, executable, invoke, contracts });

  return async function onboard({ lcsc, query, datasheet, fromSymbol = false, datasheetOrigin = null } = {}) {
    const run = createEdaRun({
      contracts,
      actions,
      outputRoot,
      now,
      start: runId => ({
        schemaVersion: 1,
        runId,
        startedAt: now().toISOString(),
        source: { cli: 'lceda-pro', sessionId, entry: 'agent:device' },
        request: { lcsc: lcsc ?? null, query: query ?? null, datasheet: datasheet ?? null, ...(fromSymbol ? { fromSymbol: true } : {}), ...(datasheetOrigin ? { datasheetOrigin } : {}) },
        actions: [],
        stages: [],
        writeAttempted: false,
        wroteToEda: false,
      }),
    });
    const { runAction, record, persistRecord, runDirectory } = run;
    const finish = (status, extra = {}) => {
      record.status = status;
      record.finishedAt = now().toISOString();
      persistRecord();
      return { status, runId: run.runId, runDirectory, wroteToEda: false, ...extra };
    };
    try {
      runPreflight(run, sessionId);
      const resolved = runAction('resolveLibraryDevice', lcsc ? { lcsc } : { query }, 'resolve');
      const device = chooseDevice(resolved.devices, { lcsc, query });
      record.candidates = resolved.devices.map(brief);
      if (!device) {
        if (lcsc || !resolved.devices.length) return finish('unsupported', { reason: `器件库里没有找到 ${lcsc ?? `“${query}”`}。` });
        return finish('needs_clarification', {
          missing: ['device'],
          questions: ['器件库里有多个匹配，请回复要入库的 C 编号：\n' + resolved.devices.map(item => `  - ${item.supplierPart}：${item.title}（${item.manufacturerPart ?? '型号未知'}）`).join('\n')],
        });
      }

      if (fromSymbol) {
        // No datasheet at all: the pins are the library symbol's, and the model says what it knows of the part around them.
        const symbolPins = device.symbolPins ?? [];
        const entryPath = path.join(learnedDirectory, `${device.supplierPart}.json`);
        const standing = readEntry(entryPath);
        if (standing?.datasheet && standing?.crossCheck?.status === 'match') {
          record.keptEntry = path.relative(REPO_ROOT, entryPath).replaceAll(path.sep, '/');
          return finish('learned', { device: brief(device), datasheet: standing.datasheet, crossCheck: standing.crossCheck, entryPath: record.keptEntry, kept: '库里已有按数据手册学会的条目，原样保留', review: standing.review?.status ?? 'auto' });
        }
        if (!symbolPins.length || symbolPins.some(pin => !String(pin.pinName ?? '').trim() || String(pin.pinName).trim() === String(pin.pinNumber))) {
          return finish('unsupported', { device: brief(device), reason: '器件库没有这个器件的数据手册，库里的符号也没有给引脚写名称，学不了。' });
        }
        const ask = instructions => knowledgeFromSymbol({ part: brief(device), symbolPins, apiKey, model, baseUrl, fetchImpl, timeoutMs, api, thinking, instructions });
        let written;
        let crossCheck;
        try {
          written = await ask();
          crossCheck = crossCheckSymbolPins(written.knowledge?.pins, symbolPins);
          // Asked again once when the pins written do not line up with the symbol, as a datasheet extraction is.
          if (!symbolPinsAgree(crossCheck)) {
            written = await ask(`${SYMBOL_INSTRUCTIONS}\n上一次输出没有通过确定性校验：${symbolProblems(crossCheck)}。number 必须是 librarySymbolPins 里的编号，每个恰好一条。请修正后重新输出，仍然只输出 JSON。`);
            crossCheck = { ...crossCheckSymbolPins(written.knowledge?.pins, symbolPins), retried: true };
          }
        } catch (error) {
          return finish('failed', { device: brief(device), reason: `按库里的符号写出器件知识失败：${error.message}` });
        }
        if (!symbolPinsAgree(crossCheck)) return finish('failed', { device: brief(device), reason: `写出的引脚与器件库符号对不上：${symbolProblems(crossCheck)}。` });
        crossCheck = { ...crossCheck, status: 'match' };
        const byNumber = new Map((written.knowledge.pins ?? []).map(pin => [String(pin.number), pin]));
        const pins = symbolPins.map(pin => { const mine = byNumber.get(String(pin.pinNumber)); return { number: String(pin.pinNumber), name: pin.pinName, kind: mine.kind, function: mine.function }; });
        const entry = {
          schema: 'wish2pcb.device-knowledge',
          version: 1,
          supplierPart: device.supplierPart,
          title: device.title,
          manufacturer: device.manufacturer,
          manufacturerPart: written.knowledge.manufacturerPart ?? device.manufacturerPart,
          datasheet: null,
          documentTitle: null,
          knowledge: { ...written.knowledge, pins },
          library: { datasheetUrl: null, symbolPins, footprintPads: device.footprintPads },
          crossCheck,
          provenance: { extractedAt: now().toISOString(), method: 'library-symbol-model-knowledge', model: written.model, runDirectory },
          review: { status: 'needs_review', note: '器件库没有给这个器件数据手册链接。引脚编号和名称取自库里的符号；引脚作用、类别和参数来自模型的器件知识，未经数据手册核对，不能作为电气签核。' },
          unverified: true,
        };
        fs.mkdirSync(learnedDirectory, { recursive: true });
        fs.writeFileSync(entryPath, `${JSON.stringify(entry, null, 2)}\n`);
        record.extraction = { method: 'library-symbol-model-knowledge', model: written.model, knowledge: entry.knowledge };
        record.crossCheck = crossCheck;
        record.entry = path.relative(REPO_ROOT, entryPath).replaceAll(path.sep, '/');
        return finish('learned', { device: brief(device), unverified: true, note: entry.review.note, extraction: record.extraction, crossCheck, entryPath: record.entry, review: 'needs_review' });
      }

      let document;
      const source = datasheet ?? device.datasheet;
      try {
        if (!source) throw new Error('器件库没有提供数据手册链接');
        document = await fetchDatasheet(source, fetchImpl, datasheetPause);
      } catch (error) {
        record.datasheetError = `${source ?? '无链接'}：${error.message}`;
        persistRecord();
        return finish('needs_clarification', {
          missing: ['datasheet'],
          device: brief(device),
          questions: [`没能自动拿到 ${device.manufacturerPart ?? device.supplierPart} 的数据手册（已尝试 ${source ?? '器件库未提供链接'}：${error.message}）。请回复数据手册 PDF 的链接或本地路径。`],
        });
      }
      const pdfPath = path.join(runDirectory, 'datasheet.pdf');
      fs.writeFileSync(pdfPath, document.bytes);
      // Where the datasheet came from other than the library (the web, the user) is kept with it, and said to the user.
      record.datasheet = { url: document.url, bytes: document.bytes.length, sha256: document.sha256, ...(datasheetOrigin ? { origin: datasheetOrigin } : {}) };
      persistRecord();

      let extraction;
      try {
        extraction = await extractKnowledge({ pdf: document.bytes, pdfPath, symbolPins: device.symbolPins, apiKey, model, baseUrl, fetchImpl, timeoutMs, api, thinking });
      } catch (error) {
        record.extractionError = error.message;
        persistRecord();
        return finish('failed', { device: brief(device), reason: `数据手册解析失败：${error.message}` });
      }
      // A document from anywhere but the library is this part's datasheet only when it says so itself: a search
      // for one part number turns up its relatives and its eval board as readily.
      if (datasheetOrigin && !describesPart(extraction.knowledge, device)) {
        const said = extraction.knowledge.manufacturerPart ?? extraction.knowledge.documentTitle ?? '别的器件';
        record.extractionError = `文档讲的是 ${said}，不是 ${partNumberOf(device)}`;
        persistRecord();
        return finish('failed', { device: brief(device), datasheet: record.datasheet, reason: `这份文档讲的是 ${said}，不是 ${partNumberOf(device)} 的数据手册。` });
      }
      record.extraction = { method: extraction.method, model: extraction.model, knowledge: extraction.knowledge };
      persistRecord();

      // Datasheets often describe the center or thermal pad apart from the pin table: ask once about exactly those.
      let pins = extraction.knowledge.pins;
      let crossCheck = crossCheckPins(pins, device.symbolPins, device.footprintPads);
      // The datasheet can be asked about again when the service holds it as an uploaded file, or carries it in every message.
      if (crossCheck.missingInDatasheet.length && !crossCheck.missingInLibrary.length && !crossCheck.nameMismatches.length && (extraction.fileId || api === 'chat')) {
        try {
          const found = await reconcilePins({
            fileId: extraction.fileId, pdf: document.bytes, apiKey, model, baseUrl, fetchImpl, timeoutMs, api, thinking,
            pins: crossCheck.missingInDatasheet.map(number => ({ number, libraryName: device.symbolPins.find(pin => pin.pinNumber === number).pinName })),
          });
          pins = [...pins, ...found];
          crossCheck = { ...crossCheckPins(pins, device.symbolPins, device.footprintPads), reconciled: found.map(pin => String(pin.number)) };
          record.extraction.knowledge.pins = pins;
        } catch { /* the first extraction stands and the mismatch is reported */ }
      }
      // Those pins are left out of the entry as well: there is nothing on the symbol for the model to connect.
      pins = pins.filter(pin => !crossCheck.unconnectedOnlyInDatasheet.includes(String(pin.number)));
      const entryPath = path.join(learnedDirectory, `${device.supplierPart}.json`);
      // What is learned has to line up with the library symbol. A second extraction that does not must not push out
      // an entry that does: the Type-C receptacle, learned a second time, came out with pins the symbol lacks, and
      // the part fell out of what the Agent knows.
      const standing = crossCheck.status === 'match' ? null : readEntry(entryPath);
      if (standing?.crossCheck?.status === 'match') {
        record.keptEntry = path.relative(REPO_ROOT, entryPath).replaceAll(path.sep, '/');
        return finish('learned', {
          device: brief(device),
          datasheet: record.datasheet,
          extraction: record.extraction,
          crossCheck,
          entryPath: record.keptEntry,
          kept: '这次提取的引脚与库里的符号没有对上；已有的条目是对得上的，原样保留',
          review: standing.review?.status ?? 'auto',
        });
      }
      const entry = {
        schema: 'wish2pcb.device-knowledge',
        version: 1,
        supplierPart: device.supplierPart,
        title: device.title,
        manufacturer: device.manufacturer,
        manufacturerPart: extraction.knowledge.manufacturerPart ?? device.manufacturerPart,
        datasheet: record.datasheet,
        documentTitle: extraction.knowledge.documentTitle,
        knowledge: { ...extraction.knowledge, pins },
        library: { datasheetUrl: device.datasheet, symbolPins: device.symbolPins, footprintPads: device.footprintPads },
        crossCheck,
        provenance: { extractedAt: now().toISOString(), method: extraction.method, model: extraction.model, runDirectory },
        review: { status: crossCheck.status === 'match' ? 'auto' : 'needs_review', note: 'Agent 自动提取并与器件库符号引脚交叉核对；未经工程审核，不能作为电气签核。' },
      };
      fs.mkdirSync(learnedDirectory, { recursive: true });
      fs.writeFileSync(entryPath, `${JSON.stringify(entry, null, 2)}\n`);
      record.crossCheck = crossCheck;
      record.entry = path.relative(REPO_ROOT, entryPath).replaceAll(path.sep, '/');
      return finish(crossCheck.status === 'match' ? 'learned' : 'learned_needs_review', {
        device: brief(device),
        datasheet: record.datasheet,
        extraction: record.extraction,
        crossCheck,
        entryPath: record.entry,
        review: entry.review.status,
      });
    } catch (error) {
      return finish('failed', { reason: error.message });
    }
  };
}

/** CLI flow: the command line is tried first; an answer the user gives outranks it on retry. */
async function onboardDevice(options, { askClarification, onboarder = createDeviceOnboarder({ sessionId: options.sessionId }) } = {}) {
  // Each clarification names what is missing; the answer to "device" is the C-number to learn.
  const answerTo = (answers, field) => answers.find(item => item.missing.includes(field))?.answer;
  return withClarifications(answers => {
    const datasheet = answerTo(answers, 'datasheet') ?? options.datasheet;
    return onboarder({
      lcsc: answerTo(answers, 'device') ?? options.lcsc,
      query: options.query,
      datasheet,
      // A datasheet given on the command line or in an answer is the user's.
      datasheetOrigin: datasheet ? 'user' : null,
      // From the library symbol and the model's knowledge of the part, when the library holds no datasheet for it.
      fromSymbol: options.fromSymbol === true,
    });
  }, askClarification);
}

module.exports = { crossCheckPins, crossCheckSymbolPins, createDeviceOnboarder, describesPart, fetchDatasheet, onboardDevice };
