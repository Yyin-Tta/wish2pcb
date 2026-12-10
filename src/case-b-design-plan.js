'use strict';
const { ESP32C3_MODULE_PINS, validateEsp32C3ModulePlan } = require('./case-b-esp32c3-pin-plan');
const { validateSht30PinPlan } = require('./case-b-sht30-pin-plan');

/** Decisions the Agent may establish by verification instead of a user quote: only these, and only with a method and evidence. */
const AGENT_VERIFIABLE_FIELDS = new Set(['pcb.sht30FootprintVerified']);

function validateCaseBDesignPlan(plan, requirements, { requestText } = {}) {
  const errors = [];
  const reviewItems = [];
  const missing = [];
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    return { status: 'invalid', errors: ['designPlan 必须是对象。'], reviewItems, missing };
  }

  const mcu = validateEsp32C3ModulePlan({ ...plan.mcu, schemaVersion: plan.schemaVersion });
  const sensor = validateSht30PinPlan({ schemaVersion: plan.schemaVersion, sensor: plan.sensor, components: plan.components });
  errors.push(...mcu.errors.map(error => `MCU: ${error}`), ...sensor.errors.map(error => `SHT30: ${error}`));

  const strapSignals = new Set(['GPIO2', 'GPIO8', 'GPIO9']);
  for (const [pad, signal] of Object.entries(ESP32C3_MODULE_PINS)) {
    const assignedNet = plan.mcu?.pinToNet?.[pad];
    if (strapSignals.has(signal) && typeof assignedNet === 'string' && assignedNet !== 'NC') {
      reviewItems.push(`ESP32-C3 ${signal} (pad ${pad}) 已分配到 ${assignedNet}；须核实复位采样电平、外部上下拉/负载与目标启动模式。`);
    }
  }

  if (plan.mcu?.pinToNet && plan.sensor?.pinToNet) {
    const gpioNets = new Set(Object.entries(ESP32C3_MODULE_PINS)
      .filter(([, signal]) => signal.startsWith('GPIO'))
      .map(([pad]) => plan.mcu.pinToNet[pad])
      .filter(net => typeof net === 'string' && net !== 'NC'));
    for (const [sensorPin, label] of [['1', 'SDA'], ['4', 'SCL']]) {
      const net = plan.sensor.pinToNet[sensorPin];
      if (typeof net === 'string' && !gpioNets.has(net)) errors.push(`SHT30 ${label} 网络 ${net} 未连接到任何 ESP32-C3 GPIO 焊盘。`);
    }
  }

  const decisions = plan.decisions;
  if (!decisions || typeof decisions !== 'object' || Array.isArray(decisions)) {
    errors.push('decisions 必须提供 i2c/sensor/power/programming/pcb 各子对象。');
  }
  const required = {
    'i2c.sdaGpio': decisions?.i2c?.sdaGpio,
    'i2c.sclGpio': decisions?.i2c?.sclGpio,
    'i2c.frequencyHz': decisions?.i2c?.frequencyHz,
    'i2c.busCapacitancePF': decisions?.i2c?.busCapacitancePF,
    'i2c.pullupOhm': decisions?.i2c?.pullupOhm,
    'sensor.addrNet': decisions?.sensor?.addrNet,
    'sensor.alertStrategy': decisions?.sensor?.alertStrategy,
    'sensor.nresetStrategy': decisions?.sensor?.nresetStrategy,
    'power.regulatorPart': decisions?.power?.regulatorPart,
    'power.currentBudgetMA': decisions?.power?.currentBudgetMA,
    'programming.interface': decisions?.programming?.interface,
    'pcb.layers': decisions?.pcb?.layers,
    'pcb.outline': decisions?.pcb?.outline,
    'pcb.sht30FootprintVerified': decisions?.pcb?.sht30FootprintVerified,
  };
  for (const [field, value] of Object.entries(required)) {
    if (value === null || value === undefined || value === '') missing.push(field);
  }
  const confirmations = Array.isArray(plan.confirmations) ? plan.confirmations : [];
  const confirmationsByField = new Map();
  for (const confirmation of confirmations) {
    if (!confirmation || typeof confirmation.field !== 'string' || typeof confirmation.quote !== 'string' || !confirmation.quote.trim()) {
      errors.push('confirmations 每项必须包含 field 与非空 quote。');
      continue;
    }
    if (confirmationsByField.has(confirmation.field)) errors.push(`confirmations.${confirmation.field} 不得重复。`);
    confirmationsByField.set(confirmation.field, confirmation.quote);
    if (typeof requestText !== 'string' || !requestText.includes(confirmation.quote)) errors.push(`confirmations.${confirmation.field} 的 quote 不是原始用户请求的连续原文。`);
  }
  const agentVerified = new Set((Array.isArray(plan.agentVerifications) ? plan.agentVerifications : [])
    .filter(item => item?.value === true && AGENT_VERIFIABLE_FIELDS.has(item.field) && typeof item.method === 'string' && item.method && typeof item.evidence === 'string' && item.evidence)
    .map(item => item.field));
  for (const [field, value] of Object.entries(required)) {
    if (value === null || value === undefined || value === '') continue;
    if (!confirmationsByField.has(field) && !agentVerified.has(field)) missing.push(`confirmation.${field}`);
  }
  for (const field of confirmationsByField.keys()) {
    if (!Object.hasOwn(required, field)) errors.push(`confirmations.${field} 不是可确认的设计决策字段。`);
    else if (required[field] === null || required[field] === undefined || required[field] === '') errors.push(`confirmations.${field} 存在引用，但对应决策为空。`);
  }
  for (const field of missing) reviewItems.push(`需要用户确认或提供证据：${field}。`);

  const i2c = decisions?.i2c;
  if (plan.sensor?.pinToNet?.['1'] === plan.sensor?.pinToNet?.['4']) {
    errors.push('SHT30 SDA 与 SCL 不得连接到同一网络。');
  }
  if (i2c) {
    if (i2c.sdaGpio != null && i2c.sdaGpio === i2c.sclGpio) errors.push('I2C SDA 与 SCL 必须使用不同的 ESP32-C3 GPIO。');
    for (const field of ['frequencyHz', 'busCapacitancePF', 'pullupOhm']) {
      if (i2c[field] != null && (!Number.isFinite(i2c[field]) || i2c[field] <= 0)) errors.push(`i2c.${field} 必须为正的有限数值。`);
    }
    if (i2c.pullupOhm != null) {
      for (const line of ['SDA', 'SCL']) {
        const declared = Object.values(plan.components ?? {}).some(component => component?.kind === 'pullup' && component.line === line && component.to === 'VDD' && component.resistanceOhm === i2c.pullupOhm);
        if (!declared) errors.push(`i2c.pullupOhm=${i2c.pullupOhm} 未在 components 中为 ${line} 声明匹配的上拉电阻。`);
      }
    }
    for (const [decisionKey, sensorPin, sensorLabel] of [['sdaGpio', '1', 'SDA'], ['sclGpio', '4', 'SCL']]) {
      const gpio = i2c[decisionKey];
      if (gpio == null) continue;
      const pads = Object.entries(ESP32C3_MODULE_PINS).filter(([, signal]) => signal === gpio);
      if (pads.length !== 1) {
        errors.push(`i2c.${decisionKey} 必须是唯一有效的 ESP32-C3 GPIO（如 GPIO0）。`);
        continue;
      }
      if (plan.mcu?.pinToNet?.[pads[0][0]] !== plan.sensor?.pinToNet?.[sensorPin]) {
        errors.push(`i2c.${decisionKey} 与 SHT30 ${sensorLabel} 的 pin-to-net 网络不一致。`);
      }
    }
  }
  const sensorDecision = decisions?.sensor;
  if (sensorDecision?.addrNet != null && !['VDD', 'VSS'].includes(sensorDecision.addrNet)) errors.push('sensor.addrNet 只能是 VDD 或 VSS。');
  if (sensorDecision?.addrNet != null && plan.sensor?.pinToNet?.['2'] !== sensorDecision.addrNet) errors.push('SHT30 ADDR 决策与 pin 2 网络不一致。');
  if (sensorDecision?.alertStrategy === 'NC' && plan.sensor?.pinToNet?.['3'] !== 'NC') errors.push('ALERT 决策为 NC，但 SHT30 pin 3 未声明 NC。');
  if (sensorDecision?.alertStrategy === 'GPIO' && plan.sensor?.pinToNet?.['3'] !== 'ALERT') errors.push('ALERT 决策为 GPIO，但 SHT30 pin 3 未连接 ALERT 网络。');
  if (sensorDecision?.alertStrategy === 'GPIO' && sensorDecision.alertGpio) {
    const pads = Object.entries(ESP32C3_MODULE_PINS).filter(([, signal]) => signal === sensorDecision.alertGpio);
    if (pads.length !== 1 || plan.mcu?.pinToNet?.[pads[0]?.[0]] !== 'ALERT') errors.push('sensor.alertGpio 与 MCU ALERT 网络不一致。');
  }
  if (sensorDecision?.nresetStrategy === 'NC' && plan.sensor?.pinToNet?.['6'] !== 'NC') errors.push('nRESET 决策为 NC，但 SHT30 pin 6 未声明 NC。');
  if (sensorDecision?.nresetStrategy === 'RESET_PULLUP' && plan.sensor?.pinToNet?.['6'] !== 'RESET_PULLUP') errors.push('nRESET 决策为 RESET_PULLUP，但 SHT30 pin 6 网络不一致。');
  if (sensorDecision?.alertStrategy === 'GPIO' && !sensorDecision.alertGpio) missing.push('sensor.alertGpio');
  if (sensorDecision?.alertStrategy === 'NC' && sensorDecision.alertGpio) errors.push('ALERT 选择 NC 时不得同时指定 alertGpio。');
  if (sensorDecision?.alertStrategy != null && !['NC', 'GPIO'].includes(sensorDecision.alertStrategy)) errors.push('sensor.alertStrategy 只能是 NC 或 GPIO。');
  if (sensorDecision?.nresetStrategy != null && !['NC', 'RESET_PULLUP'].includes(sensorDecision.nresetStrategy)) errors.push('sensor.nresetStrategy 只能是 NC 或 RESET_PULLUP。');
  if (Number.isFinite(decisions?.power?.currentBudgetMA) && decisions.power.currentBudgetMA <= 0) errors.push('power.currentBudgetMA 必须大于 0。');
  if (decisions?.power?.regulatorPart && !Object.values(plan.components ?? {}).some(component => component?.kind === 'regulator' && component.partNumber === decisions.power.regulatorPart)) errors.push('power.regulatorPart 未对应到 components 中具有相同 partNumber 的稳压器实例。');
  if (decisions?.programming?.interface != null && !['USB', 'UART', 'NONE'].includes(decisions.programming.interface)) errors.push('programming.interface 必须是 USB、UART 或 NONE。');
  const requestedLayers = requirements?.constraints?.layers;
  if (Number.isInteger(requestedLayers) && Number.isInteger(decisions?.pcb?.layers) && decisions.pcb.layers !== requestedLayers) {
    errors.push(`pcb.layers=${decisions.pcb.layers} 与用户需求 constraints.layers=${requestedLayers} 不一致。`);
  }
  const usbProgramming = requirements?.constraints?.usbProgramming;
  if (typeof usbProgramming === 'boolean' && decisions?.programming?.interface != null) {
    if (usbProgramming && decisions.programming.interface !== 'USB') errors.push('用户要求 USB 编程，但 decisions.programming.interface 不是 USB。');
    if (!usbProgramming && decisions.programming.interface === 'USB') errors.push('用户明确未要求 USB 编程，计划不得擅自选择 USB 接口。');
  }
  const requiredProgrammingNets = {
    USB: [['26', 'USB_D-'], ['27', 'USB_D+']],
    UART: [['30', 'UART_RX'], ['31', 'UART_TX']],
  }[decisions?.programming?.interface];
  if (requiredProgrammingNets) {
    for (const [pad, net] of requiredProgrammingNets) {
      if (plan.mcu?.pinToNet?.[pad] !== net) {
        errors.push(`programming.interface=${decisions.programming.interface} 要求 ESP32-C3 pad ${pad} 连接到 ${net}；当前为 ${String(plan.mcu?.pinToNet?.[pad])}。`);
      }
    }
  }
  const reservedProgrammingGpios = {
    USB: new Set(['GPIO18_USB_D-', 'GPIO19_USB_D+']),
    UART: new Set(['GPIO20_U0RXD', 'GPIO21_U0TXD']),
  }[decisions?.programming?.interface];
  if (reservedProgrammingGpios) {
    const assigned = [
      ['i2c.sdaGpio', decisions?.i2c?.sdaGpio],
      ['i2c.sclGpio', decisions?.i2c?.sclGpio],
      ['sensor.alertGpio', sensorDecision?.alertGpio],
    ];
    for (const [field, gpio] of assigned) {
      if (reservedProgrammingGpios.has(gpio)) errors.push(`${field}=${gpio} 与 programming.interface=${decisions.programming.interface} 冲突；下载/调试 GPIO 不得复用为该信号。`);
    }
  }
  if (decisions?.pcb?.layers != null && (!Number.isInteger(decisions.pcb.layers) || decisions.pcb.layers < 1)) errors.push('pcb.layers 必须为正整数。');
  if (typeof decisions?.pcb?.sht30FootprintVerified === 'boolean' && decisions.pcb.sht30FootprintVerified !== true) errors.push('SHT30 封装未核实，不能作为可进入工程写入的决定。');

  reviewItems.push(...mcu.reviewItems.map(item => `MCU: ${item}`), ...sensor.reviewItems.map(item => `SHT30: ${item}`));
  if (errors.length) return { status: 'invalid', errors, reviewItems, missing: [...new Set(missing)] };
  if (missing.length || mcu.status !== 'structurally_valid' || sensor.status !== 'structurally_valid') {
    return { status: 'structurally_valid_needs_review', errors: [], reviewItems, missing: [...new Set(missing)] };
  }
  return { status: 'structurally_valid', errors: [], reviewItems: [], missing: [] };
}

module.exports = { AGENT_VERIFIABLE_FIELDS, validateCaseBDesignPlan };
