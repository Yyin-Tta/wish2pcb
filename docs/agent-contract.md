# Agent 接口契约（当前阶段）

当前实现的是模型和 EDA 适配器之间的**接口边界**，不是已经接入的 LLM 或 EDA 运行器。

## 流程

1. `parseRequest(text)` 由未来的模型适配器实现，返回 `{ model, requirements }`。
2. `model` 必须包含 `provider`、`name`、`version`，用于记录每次模型运行的可复现信息。
3. `requirements` 进入 `validateRequirements`。缺少关键字段时返回澄清问题；非法字段返回错误。
4. 只有校验结果为 `ready` 时，`runRequest` 才会调用可选的 `executeRequirements(requirements)`。
5. 未配置模型时返回 `unavailable`；未配置执行器时只返回 `validated`，绝不声称已写入 EDA。

## 当前需求结构示例

```json
{
  "schemaVersion": 1,
  "description": "USB-C 供电，3.3V，一个 LED",
  "power": {
    "inputVoltageV": 5,
    "outputVoltageV": 3.3
  },
  "functions": [
    { "type": "indicator_led", "count": 1 }
  ],
  "constraints": { "layers": 2 }
}
```

这是模型适配器应产生的结构化中间表示，不是自由文本解析能力的证明。真实设计写入执行器尚未实现。已实现只读器件库查询/筛选适配器，但不创建或修改工程；连接器不可用时不能跳过校验，也不能改用 GUI 操作。
