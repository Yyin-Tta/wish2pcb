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
# Agent、模型解析与案例状态补记（2026-12-09）

## 模型适配器

实现 `src/openai-responses.js`，使用 Node.js 原生 fetch 请求可配置的 Responses API 地址，要求 `OPENAI_API_KEY` 与 `OPENAI_MODEL`，可用 `OPENAI_BASE_URL` 指向兼容服务。API 使用 JSON Schema 约束输出；成功报告服务返回的模型 ID 和 response ID，再由原有 `runRequest` 执行确定性需求校验。`npm run agent:parse -- "..."` 只解析并校验，不写 EDA。当前无模型密钥的隔离测试覆盖请求构造、模型来源记录、认证配置缺失、HTTP 错误与 JSON 解析；没有进行真实模型调用，因此不能声称模型端到端已跑通。尚未实现真实 EDA 写入执行器。

## 离线案例扩展

- B：固定 ESP32-C3/I2C 温度传感器需求结构通过校验；没有选器件、库存或生成 EDA 工程。
- C：固定网表前后快照以器件和网络 allow-list 核对增量范围；测试会拒绝触及锁定器件/网络的改动。它不读取真实 A 工程、不执行修改。
- F：固定不可修复 DRC 违规以失败状态和原始违规内容返回；没有在 EDA 现场制造 DRC 违规。

所以六个命令入口是可复现的离线规则夹具，不等同于六个完整 EDA 案例。
