'use strict';

const ESP32C3_MODULE_PINS = Object.freeze({
  ...Object.fromEntries([1, 2, 11, 14, ...Array.from({ length: 18 }, (_, index) => index + 36)].map(pin => [String(pin), 'GND'])),
  '3': '3V3',
  '4': 'NC', '7': 'NC', '9': 'NC', '10': 'NC', '15': 'NC', '17': 'NC',
  '24': 'NC', '25': 'NC', '28': 'NC', '29': 'NC', '32': 'NC', '33': 'NC', '34': 'NC', '35': 'NC',
  '5': 'GPIO2', '6': 'GPIO3', '8': 'EN', '12': 'GPIO0', '13': 'GPIO1', '16': 'GPIO10',
  '18': 'GPIO4', '19': 'GPIO5', '20': 'GPIO6', '21': 'GPIO7', '22': 'GPIO8', '23': 'GPIO9',
  '26': 'GPIO18_USB_D-', '27': 'GPIO19_USB_D+', '30': 'GPIO20_U0RXD', '31': 'GPIO21_U0TXD',
});

/**
 * Structural check against ESP32-C3-MINI-1 datasheet v2.2 pad identities.
 * It deliberately never returns `ready`: electrical, boot, RF/layout and supply reviews remain separate gates.
 */
function validateEsp32C3ModulePlan(plan) {
  const errors = [];
  const reviewItems = [];
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    return { status: 'invalid', errors: ['plan 必须是对象。'], reviewItems };
  }
  if (plan.schemaVersion !== 1) errors.push('schemaVersion 必须为 1。');
  if (plan.part !== 'ESP32-C3-MINI-1-H4X') errors.push('part 必须明确为 ESP32-C3-MINI-1-H4X；其他模组变体需单独核查。');
  const pinToNet = plan.pinToNet;
  if (!pinToNet || typeof pinToNet !== 'object' || Array.isArray(pinToNet)) {
    errors.push('pinToNet 必须是模组焊盘编号到网络名的对象。');
  } else {
    for (const [pin, requiredSignal] of Object.entries(ESP32C3_MODULE_PINS)) {
      const net = pinToNet[pin];
      if (typeof net !== 'string' || net.trim() === '') {
        errors.push(`ESP32-C3 module pin ${pin} (${requiredSignal}) 缺少网络或 NC 声明。`);
      } else if (['GND', '3V3', 'NC'].includes(requiredSignal) && net !== requiredSignal) {
        errors.push(`ESP32-C3 module pin ${pin} 必须声明为 ${requiredSignal}；当前为 ${net}。`);
      } else if (requiredSignal === 'EN' && net === 'NC') {
        errors.push('ESP32-C3 EN pin 8 不得悬空/声明 NC。');
      } else if (/^(UNASSIGNED|TBD|UNKNOWN)/i.test(net)) {
        errors.push(`ESP32-C3 module pin ${pin} 不能使用占位网络名 ${net}。`);
      }
    }
    for (const pin of Object.keys(pinToNet)) {
      if (!Object.hasOwn(ESP32C3_MODULE_PINS, pin)) errors.push(`ESP32-C3 pinToNet 包含未知焊盘 ${pin}。`);
    }
  }

  reviewItems.push('GPIO2/GPIO8/GPIO9 涉及启动 strap；必须对照预期启动模式、复位采样电平和外部负载审核。');
  reviewItems.push('3V3 电源方案及瞬态电流、入口保护/电容、去耦和 EN 上电/复位时序尚未审核。');
  reviewItems.push('USB D-/D+、UART 下载/调试选择及相应保护/布线要求尚未审核。');
  reviewItems.push('ESP32-C3-MINI-1 PCB 天线净空、模块方向、板边/外壳关系和推荐 land pattern 几何尚未验证。');
  reviewItems.push('GPIO 网络分配仅完成结构声明；功能复用冲突、启动期行为及整板电气规则尚未验证。');

  if (errors.length) return { status: 'invalid', errors, reviewItems };
  return { status: 'structurally_valid_needs_review', errors: [], reviewItems };
}

module.exports = { ESP32C3_MODULE_PINS, validateEsp32C3ModulePlan };
