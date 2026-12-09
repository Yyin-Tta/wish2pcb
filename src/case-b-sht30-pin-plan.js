'use strict';

const SHT30_REQUIRED_PINS = Object.freeze({
  '1': { name: 'SDA', allowed: ['SDA'] },
  '2': { name: 'ADDR', allowed: ['VDD', 'VSS'] },
  '3': { name: 'ALERT', allowed: ['NC', 'ALERT'] },
  '4': { name: 'SCL', allowed: ['SCL'] },
  '5': { name: 'VDD', allowed: ['VDD'] },
  '6': { name: 'nRESET', allowed: ['NC', 'RESET_PULLUP'] },
  '7': { name: 'R', allowed: ['VSS'] },
  '8': { name: 'VSS', allowed: ['VSS'] },
  '9': { name: 'EPAD', allowed: ['VSS'] },
});

/**
 * Validate a declared SHT30-DIS connection plan. This checks declarations only;
 * it does not create an EDA schematic or prove routing/placement/electrical safety.
 */
function validateSht30PinPlan(plan) {
  const errors = [];
  const reviewItems = [];
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    return { status: 'invalid', errors: ['plan 必须是对象。'], reviewItems };
  }
  if (plan.schemaVersion !== 1) errors.push('schemaVersion 必须为 1。');
  const sensor = plan.sensor;
  if (!sensor || typeof sensor !== 'object' || Array.isArray(sensor)) {
    errors.push('sensor 必须提供器件及 pinToNet。');
  } else {
    if (sensor.part !== 'SHT30-DIS') errors.push('sensor.part 必须为 SHT30-DIS。');
    const pinToNet = sensor.pinToNet;
    if (!pinToNet || typeof pinToNet !== 'object' || Array.isArray(pinToNet)) {
      errors.push('sensor.pinToNet 必须是引脚到网络的对象。');
    } else {
      for (const [pin, rule] of Object.entries(SHT30_REQUIRED_PINS)) {
        const net = pinToNet[pin];
        if (typeof net !== 'string' || !rule.allowed.includes(net)) {
          errors.push(`SHT30 pin ${pin} (${rule.name}) 必须连接到 ${rule.allowed.join(' 或 ')}；当前为 ${String(net)}。`);
        }
      }
      for (const pin of Object.keys(pinToNet)) {
        if (!Object.hasOwn(SHT30_REQUIRED_PINS, pin)) errors.push(`SHT30 pinToNet 包含未知引脚 ${pin}。`);
      }
    }
  }

  const components = plan.components;
  if (!components || typeof components !== 'object' || Array.isArray(components)) {
    errors.push('components 必须列出外围器件。');
  } else {
    const decouplers = Object.entries(components).filter(([, c]) =>
      c && c.kind === 'capacitor' && Number(c.valueNF) === 100 &&
      Array.isArray(c.between) && c.between.length === 2 &&
      new Set(c.between).has('VDD') && new Set(c.between).has('VSS'));
    if (decouplers.length === 0) errors.push('缺少跨接 VDD/VSS 的 100 nF 去耦电容声明。');
    else if (!decouplers.some(([, c]) => c.placement === 'near_sensor')) {
      reviewItems.push('100 nF 电容虽已声明，但未声明靠近 SHT30 放置；且本校验器不能验证实际几何距离。');
    } else {
      reviewItems.push('去耦靠近传感器仅为声明，实际 PCB 距离尚未由几何/EDA 回读验证。');
    }
    if (sensor?.pinToNet?.['6'] === 'RESET_PULLUP' && !Object.values(components).some(c =>
      c && c.kind === 'resistor' && c.role === 'nreset_pullup' && c.from === 'nRESET' && c.to === 'VDD' && Number.isFinite(c.resistanceOhm) && c.resistanceOhm >= 2000)) {
      errors.push('nRESET 使用 RESET_PULLUP 时必须声明串联至 VDD 且阻值不小于 2000 Ω 的电阻。');
    }
    const pullups = Object.entries(components).filter(([, c]) => c && c.kind === 'pullup');
    if (pullups.length < 2 || !pullups.some(([, c]) => c.line === 'SDA' && c.to === 'VDD' && Number.isFinite(c.resistanceOhm) && c.resistanceOhm > 0) ||
        !pullups.some(([, c]) => c.line === 'SCL' && c.to === 'VDD' && Number.isFinite(c.resistanceOhm) && c.resistanceOhm > 0)) {
      reviewItems.push('SDA/SCL 上拉尚未形成完整数值方案；须根据总线电容、频率、电压及 MCU 条件计算，当前不得定值。');
    }
  }

  if (errors.length) return { status: 'invalid', errors, reviewItems };
  return { status: reviewItems.length ? 'structurally_valid_needs_review' : 'structurally_valid', errors: [], reviewItems };
}

module.exports = { SHT30_REQUIRED_PINS, validateSht30PinPlan };

