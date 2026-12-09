'use strict';
const { ESP32C3_MODULE_PINS, validateEsp32C3ModulePlan } = require('./case-b-esp32c3-pin-plan');
const { validateSht30PinPlan } = require('./case-b-sht30-pin-plan');

function validateCaseBDesignPlan(plan) {
  const errors = [];
  const reviewItems = [];
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    return { status: 'invalid', errors: ['designPlan 必须是对象。'], reviewItems };
  }
  const mcu = validateEsp32C3ModulePlan({ ...plan.mcu, schemaVersion: plan.schemaVersion });
  const sensor = validateSht30PinPlan({
    schemaVersion: plan.schemaVersion,
    sensor: plan.sensor,
    components: plan.components,
  });
  errors.push(...mcu.errors.map(error => `MCU: ${error}`), ...sensor.errors.map(error => `SHT30: ${error}`));
  if (plan.mcu?.pinToNet && plan.sensor?.pinToNet) {
    const gpioNets = new Set(Object.entries(ESP32C3_MODULE_PINS)
      .filter(([, signal]) => signal.startsWith('GPIO'))
      .map(([pin]) => plan.mcu.pinToNet[pin])
      .filter(net => typeof net === 'string' && net !== 'NC'));
    for (const [sensorPin, label] of [['1', 'SDA'], ['4', 'SCL']]) {
      const net = plan.sensor.pinToNet[sensorPin];
      if (typeof net === 'string' && !gpioNets.has(net)) errors.push(`SHT30 ${label} 网络 ${net} 未连接到任何 ESP32-C3 GPIO 焊盘。`);
    }
  }
  reviewItems.push(...mcu.reviewItems.map(item => `MCU: ${item}`), ...sensor.reviewItems.map(item => `SHT30: ${item}`));
  if (errors.length) return { status: 'invalid', errors, reviewItems };
  if (mcu.status !== 'structurally_valid' || sensor.status !== 'structurally_valid') {
    return { status: 'structurally_valid_needs_review', errors: [], reviewItems };
  }
  return { status: 'structurally_valid', errors: [], reviewItems: [] };
}

module.exports = { validateCaseBDesignPlan };
