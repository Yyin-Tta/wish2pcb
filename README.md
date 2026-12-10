# wish2pcb：许愿式硬件开发 Agent

#嘉立创EDA AI生态热身赛

wish2pcb 面向不熟悉 EDA 的创客、学生和软件工程师：用一句话提出硬件需求，得到嘉立创EDA专业版里真实的原理图、PCB、BOM 和制造文件。它通过官方 `lceda-pro` CLI 驱动编辑器，不依赖截图或界面模拟。

## 当前状态（2026-12-10）

**Agent 能从一句话需求自己设计出一块板，也能用一句话在它交付的板上改版。** 电路和布局由模型设计；Agent 负责选型、校验、写入 EDA、回读、DRC 和导出，并把报错反馈给模型，直到通过或达到尝试上限。模型和 EDA 之间的中间产物是设计数据（JSON）：模型只输出设计数据，调用 `lceda-pro` 的是 Agent 的确定性代码和固定的编辑器脚本。

| 环节 | 状态 |
|---|---|
| 理解需求 | 需求整理成可以逐条核对的结构：功能、接线要求（如“ALERT 接 GPIO”）、用户说过的电压。只有模型和工具都定不了的信息才问用户 |
| 由模型设计电路和布局 | 2026-12-10 在真实模型上完成案例 A、B、B′；校验器把模型的错误打回去重做 |
| 写入 EDA、回读、DRC、导出 | 三个案例都是：引脚回读与设计一致，原理图和 PCB 的 DRC 为 0，导出 Gerber、BOM 和坐标文件 |
| 把 EDA 的报错反馈给模型 | 真实运行里见过：布线后 DRC 报间距不足，明细交给模型，重排布局后通过；达不成时如实报告失败 |
| 器件入库：查库、下载数据手册、提取、核对、保存 | Agent 入口在真实 EDA 上跑通 6 个场景；还没有接进设计回路 |
| 用一句话改版 | 2026-12-10 在真实模型上完成案例 C：在 A 的同一个工程里“把 LED 换成两个”，只新增两个器件和一个网络，前后两次回读网表的对比可以复核。只跑通这一种修改 |

验收案例的状态见[验收表](docs/acceptance.md)。这些结果都没有电气签核，不可投板。

## 本地运行

需要 Node.js 20 或更高版本，没有第三方依赖。连接 EDA 的命令还需要嘉立创EDA专业版桌面客户端 4.1.70 以上版本，已登录并处于在线模式；本项目在 4.1.126 上验证。先运行 `lceda-pro doctor` 确认已连接，再用 `lceda-pro session list` 取 `status=alive`、`origin=user` 的会话 ID。

### 设计一块板

复制 `.env.example` 为 `.env`，填写 `OPENAI_API_KEY`；`OPENAI_MODEL` 和 `OPENAI_BASE_URL` 指向兼容 Responses API 的服务，默认配置是 DeepSeek `deepseek-flash`。

```powershell
Copy-Item .env.example .env
npm run agent:design:env -- --session YOUR_ALIVE_SESSION_ID "ESP32-C3 + SHT30 温湿度板，ALERT 接 GPIO"
```

命令从一句话需求出发：解析需求，模型设计电路和布局，校验，写入 EDA，逐引脚回读并运行原理图 DRC，导入 PCB、摆放、布线并运行 PCB DRC，最后在回读的网表上逐条核对需求并导出制造文件。EDA 拒绝了设计时，明细会交给模型修改后重来，默认最多 3 次 EDA 尝试（`--max-eda-attempts N`）。

输出是一份 JSON 摘要：状态、解析出的需求、设计说明和 Agent 替用户做的选择、每条需求的核对结果、回读和 DRC 的结果、导出文件，以及没有验证的事项。完整记录写在 `out/design-runs/<run-id>/design-run.json`（模型每一轮的原始输出和错误）和 `out/agent-runs/<run-id>/`（每个 EDA 动作的输入输出、导出文件）。退出码：`0` 导出成功，`3` Agent 需要用户回答而没有人回答，`2` 其他。

**临时工程**：每次运行都在账户里建一个 `wish2pcb …` 工程，成功后保留它作为交付物。这个客户端不能通过接口删除工程，所以失败的运行会清空自己建的文档，留下的空工程由下一次运行复用。

### 用一句话改版

```powershell
npm run agent:revise:env -- --session YOUR_ALIVE_SESSION_ID --of out/design-runs/某次运行/design-run.json "把 LED 换成两个"
```

`--of` 指向一次导出成功的运行的记录，改版就在那次交付的工程上做，不另建工程。模型拿到上一版的设计和这句修改要求，输出新版，并声明这次会动哪些器件和网络。Agent 对比新旧两版得出改动清单；清单里有模型没声明的东西就打回去。写入前先回读一次网表，必须和交付时一致；写入后再回读一次，两次的差异必须全部落在改动清单里。最终失败时，Agent 用同样的步骤把工程恢复成上一版的设计。

新版的板子同样带着交付记录，可以接着改。改版会把 PCB 上的走线、过孔、板框和净空区全部重做：网表对比证明的是器件和网络的改动都在清单里，不能证明没变的网络在板上的走线和上一版相同。

### Agent 提问时谁来回答

| 参数 | 回答的人 |
|---|---|
| 不加 | 没有人：Agent 返回 `needs_clarification` 和问题，不写入 EDA |
| `--clarify` | 你，在终端里 |
| `--simulate-user` | 模型扮演的、提出这句需求的人。它只看得到这句需求、Agent 的问题和它自己给过的回答 |
| `--dialogue 文件` | 录下的对话。用于回归：Agent 的提问和录制对不上时会报告不匹配 |

### 开发和回归时的两个角色

开发时同一个助手扮演用户和开发者，两者隔离：

- 用户角色只知道最初那句需求和 Agent 展示给它的提问、方案说明和结果。`--simulate-user` 把这句话、Agent 的问题和它自己给过的回答交给模型，别的都不给：运行记录、设计、开发者掌握的事实都到不了它那里。
- 开发者角色只看运行记录，在两次运行之间修改 Agent，运行过程中不插手，也不手工修改某次运行产出的设计。

一次运行提问之后，`out/design-runs/<run-id>/design-run.json` 里的 `dialogue` 就是录下的对话，把它存成 `{ "request": "…", "rounds": [{ "questions": ["…"], "answer": "…" }] }` 即可用 `--dialogue` 重放。

### 测试

```powershell
npm test
```

99 项离线测试，不需要 EDA，也不需要模型。其中执行器和设计器的测试用假的 `lceda-pro` 和假的模型，只说明编排顺序、反馈内容和终态，不代表真实编辑器和模型的行为。

### 需求解析

```powershell
npm run agent:parse:env -- "ESP32-C3 + SHT30 温湿度板，ALERT 接 GPIO"
```

只调用模型，不写入 EDA：把需求整理成结构化对象并做确定性校验，输出被校验器拒绝时把错误反馈给模型重试。

### 器件入库

```powershell
# 按 C 编号
npm run agent:device:env -- --session YOUR_ALIVE_SESSION_ID --lcsc C77361
# 按型号搜索；有多个候选时让 Agent 在终端里提问
npm run agent:device:env -- --session YOUR_ALIVE_SESSION_ID --query "SHT31-DIS" --clarify
```

- **自动获取数据手册**：Agent 先在器件库中只读查找器件，取库里的数据手册链接，下载其中的 PDF 并记录哈希。
- **找不到就问用户**：器件库没有这个器件、型号对应多个候选，或手册下载不了时，Agent 说明已经尝试过的来源，请用户给出 C 编号或 PDF 的链接、本地路径。
- **如何解析**：PDF 上传到模型服务做版面识别，按严格 JSON Schema 提取逐引脚的编号、名称、类型和带出处的数据手册事实，再与器件库符号的引脚做确定性交叉核对。缺了引脚时只针对它补问一次。
- **存放在哪里**：`devices.local/<C编号>.json`（不入库）。引脚与库符号核对一致的条目可以直接用于设计，结果里标明“未经复核”；开发者复核后并入 `src/device-knowledge.js` 的已复核条目，优先使用。

证据见 [`docs/evidence/device-onboarding-2026-12-10/`](docs/evidence/device-onboarding-2026-12-10/summary.json)。

### 器件筛选（只读）

```powershell
npm run eda:select -- --session YOUR_ALIVE_SESSION_ID --pin-count 2 --query "排针 2.54mm 1x2P 直插"
```

只查询器件库，不写工程。退出码 `0` 表示满足全部硬约束；`2` 表示没有匹配项；`3` 表示有候选但库存或规格数据待核实；`1` 表示参数或连接错误。

## 仓库结构

```
src/          Agent 程序：编排、模型适配、器件知识、需求校验、设计器、EDA 执行与反馈
scripts/      可运行入口，以及 Agent 在编辑器里执行的脚本（scripts/eda/）
test/         测试与固定夹具
docs/         目标、验收表、代码结构、EDA 备注、立项书，以及仍然有效的运行证据
devices.local/  Agent 运行时自学、尚未复核的器件条目（不入库）
out/          每次运行的完整记录（不入库）
```

模块说明见 [`docs/architecture.md`](docs/architecture.md)。

## 已知限制

- 电气正确性没有独立签核：嘉立创EDA 没有电气仿真，电路只经过确定性规则、EDA 回读和 DRC 检查。Agent 在结果里如实说明这一点。
- 每个案例只通过了一到两次，模型输出有波动，还没有做重复运行的统计。
- 能用的器件很少：已复核的只有 ESP32-C3 模组、SHT30 和一个 3.3 V 稳压器，其余是 Agent 自学、未经复核的条目。无源器件只覆盖少数阻容值。设计过程中遇到目录里没有的器件，现在设计不了。
- 改版只跑通了一次“加一个 LED”。删器件、换器件、改接线、改板框的改版没有在真实运行里见过；失败后恢复上一版的路径只在假的 EDA 上测过。被人工在编辑器里改过的工程，Agent 会拒绝改。
- 覆铜、多层板、USB 阻抗和 ESD 都没有做。
- 封装与数据手册焊盘图的核对只覆盖 SHT30。
- 制造输出一律 `productionReady=false`：电气、热、机械和库存没有签核，不可直接投板。

## 计划

1. 把器件入库接进设计回路，目录里没有的器件由 Agent 自己去学；找不到时给出替代建议。
2. 更多种类的改版，并让改版只重做受影响的走线。
3. 重复运行固定案例，量出成功率，按失败修 Agent。
4. 请真实用户试用，按反馈改进 Agent，同时扩充器件库。

背景与范围见[立项书](docs/proposal.md)，完整口径和开发约定见 [`docs/goals.md`](docs/goals.md)，使用官方 CLI 时确认的接口行为见 [`docs/eda-notes.md`](docs/eda-notes.md)。
