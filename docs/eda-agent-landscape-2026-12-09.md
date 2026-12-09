# 板级 EDA Agent 项目调研与本项目建议

**调研日期：2026-12-09**  
**范围：**公开开源项目、商业闭源产品及其对 wish2pcb 的架构启发。闭源产品部分依据官方产品页和文档；无法从公开材料确认的内部实现均标为“推断”，厂商功能描述不视作独立工程验收结论。

## 1. 执行摘要

板级 EDA Agent 正在形成几种不同产品路线：

1. **自然语言 Agent + 原生 EDA 工具**：将模型用于需求理解、计划和工具编排，实际编辑由 EDA 操作接口完成。
2. **功能块/电路生成平台**：把需求编译成有类型的功能架构、器件方案和原理图。
3. **专用 PCB 优化器**：以完整原理图、网表、板框和规则为输入，集中解决布局布线。
4. **验证/审查 Agent**：不一定生成设计，而是根据数据手册、规则和企业规范检查已有设计。

这些路线共同指向一个混合架构：**模型负责理解和规划，结构化工程模型保存设计意图，确定性算法与 EDA 引擎执行精确操作，验证器回读结果，人工在关键节点审阅。**

wish2pcb 已有与这一路线相符的基础：Responses API 解析器、需求校验闸门、案例 A 严格匹配、官方 CLI scratch 写入、网表/DRC/持久化回读，以及 A-F 验收框架。当前关键工作是将受限案例执行器发展成可扩展的阶段状态机和规格/网表中间表示，而不是先增加多个 Agent 角色。

## 2. 开源项目

### 2.1 easyeda-agent（GitHub 上的同名独立项目）

[项目仓库](https://github.com/zhoushoujianwork/easyeda-agent) 面向 EasyEDA Pro，公开架构将系统拆为：

- **CLI/daemon**：提供有类型的动作、状态、审计、产物和校验；
- **EDA Connector 插件**：作为薄桥接层，将动作映射到 EasyEDA 官方 `eda.*` API；
- **Agent Skill**：承载工作流、领域知识和操作规范；
- **EasyEDA Pro**：实际执行设计的宿主。

这是对 wish2pcb 最直接的工程参照：把 EDA 调用集中在适配层，不让模型拼接底层 API 调用；Skill/Agent 工作流表达任务，typed action 表达可执行操作。该 GitHub 项目与当前本地 wish2pcb 仓库**同名/同领域但不是同一个代码库**，应将其视为外部参考项目。仓库介绍与连接器说明可见 [项目 README](https://github.com/zhoushoujianwork/easyeda-agent) 和 [Connector 架构](https://github.com/zhoushoujianwork/easyeda-agent/blob/main/extension/README.md)。

### 2.2 Gordian

[Gordian](https://github.com/Gordian-EDA/agent) 是面向 KiCad 的自然语言原理图/PCB Agent。其公开设计主张是：模型输出网表和功能块布局树，不直接输出坐标或铜线；确定性引擎编译原理图。PCB 阶段则使用确定性放置、Freerouting 和 KiCad DRC。

其工具面很小且有明确职责：搜索符号、读引脚信息、构建、ERC、渲染、视觉审查、完成交付。`finish` 受构建、ERC 和审查分数门槛控制。既有原理图修改通过对稳定 ID 的 add/update/remove patch 表达。可借鉴的是**冻结电气意图与布局润色分开**，以及让“完成”成为有条件的状态转换。

### 2.3 kicad-agent

[roboalchemist/kicad-agent](https://github.com/roboalchemist/kicad-agent) 是研究型 KiCad 设计工作台。公开架构包括 Pydantic AI Agent、KiCad 工具、Git 版本化工程、目标循环和网页实时审阅 UI；用户可在板图上针对焊盘、走线、过孔留下评论，Agent 在下一轮读取评论。目标循环根据 DRC 数、板尺寸、间距、区域和未处理评论等机器可检查条件判断进度。

值得借鉴的是**运行版本、目标条件和人工审阅意见与设计文件一起管理**。其 README 将项目定位为快速迭代的研究代码，演示板与测试套件是主要支持路径，应按研究原型看待。

### 2.4 PCBRouteAgent 与 PCBWorld

[PCBRouteAgent](https://github.com/chip-ai-agent/PCBRouteAgent) 把路由拆成两个互相反馈的部分：全局规划器决定连接顺序、优先级、空间/层策略；详细执行器调用 KiCad 原生 push-and-shove router 完成局部路径，并把失败反馈给规划器修订策略。

[PCBWorld](https://github.com/LGAI-Research/PCBWorld) 是 KiCad 原生交互式布线器上的 Gymnasium 环境和评估基准。每步动作由 KiCad DRC 评分，仓库含真实板数据、合成数据、规则式基线、LLM Agent 和强化学习基线。其 README 公布的 D3-A 表中，`CP` 指标为 Freerouting 0.80、GPT-5.4 LLM Agent 0.65、PPO 0.86；这只是该数据集和指标/协议下的结果，不代表所有 PCB 的普遍优劣。它支持一个实用判断：Agent 更适合做策略和调用闭环，底层几何动作及硬约束检查仍应交给路由引擎。

### 2.5 开源项目对本项目的综合启发

- EDA API 适配层应提供有限、typed、可观测的动作，而不是暴露任意脚本执行接口。
- 设计生成应使用结构化网表/功能块数据；布局树、器件位置和铜线不能与电气连通意图混为一谈。
- 编辑既有工程应采用稳定对象 ID 和显式 patch/allow-list，并能回读差异。
- Agent 的目标循环应由真实 DRC、网表、几何量和检查证据驱动，而不是由聊天文本中的“看起来完成了”驱动。
- 布线适合采用“全局策略—原生路由—失败反馈—重规划”闭环，并用真实板集评估。

## 3. 商业/闭源产品

> 下列产品的源码及内部服务实现未公开。架构一栏只写产品文档明确披露的组成；超出公开内容的设计解释会注明为推断。

### 3.1 Flux.ai：项目级硬件工作区 + 通用硬件 Agent

Flux 是一体化、云端硬件项目环境。官方文档称项目上下文可包含需求和项目文档、原理图、PCB、元件与网络、3D/CAD、固件、仿真、ERC/DRC、器件数据、价格库存和制造信息。Agent 可创建/修改原理图、布局布线、运行检查与仿真、准备制造文件；用户可在 Chat 模式讨论和审阅，在 Agent 模式执行设计工作。项目变更有历史记录，也支持跨线程工作和长任务进度。

Flux 还公开了远程 MCP：外部客户端可读取项目节点、器件、引脚、网络、PCB 信息、规则、布局图和 3D 视图，也可启动 Flux 设计线程并在完成后读回结果。路由任务依据原理图网络、板框、层叠、线宽/间距、阻抗等约束运行，文档描述可暂停/继续路由。

**公开架构可见部分：**统一项目数据与编辑器、Chat/Agent 交互模式、项目历史、后台/多线程任务、MCP 接口和设计/验证工具。  
**合理推断但未由源码确认：**Agent 通过项目对象层读取状态，再调用内部编辑、仿真、EDA 检查和制造动作；长任务由云端工作环境运行。  
**参考价值：**项目数据应成为共享持久上下文；讨论/计划与执行写入应分开；MCP 可作为外部 Coding Agent 与专用 EDA Agent 的桥；模型执行路由前应先核对结构化规则。

官方资料：[Flux 概览](https://docs.flux.ai/reference/copilot)、[How Flux works](https://docs.flux.ai/reference/flux-agent)、[Flux MCP](https://docs.flux.ai/account/flux-mcp-server)、[PCB routing](https://docs.flux.ai/reference/route-with-flux)。

### 3.2 CELUS：自然语言到功能架构与可复用电路块

CELUS Design Assistant 接受自然语言或草图，生成设计计划和功能架构，再提供电路模块、器件建议、BOM 和可导入 EDA 的设计输出。官方说明在计划获批前不会把内容写入设计。其 CUBO 是可复用的功能块，组合技术文档、原理图上下文和生命周期信息；设计中通过端口、连接关系及供电约束表达功能块之间的接口。

**架构启发：**先把用户需求编译成可审阅的功能框图，再把框图的块映射到经过验证的子电路，而非从自由文本直接生成底层 EDA 图元。对 wish2pcb 来说，CUBO 式概念可对应 LDO、USB-C 输入、MCU 最小系统、LED、传感器等带端口/参数/来源证据的模板模块。

官方资料：[CELUS Knowledge Base](https://www.celus.io/knowledge)、[What is a CUBO](https://www.celus.io/knowledge/what-is-a-cubo)、[Design Assistant](https://www.celus.io/knowledge/design-assistant-accelerating-electronics-design-with-natural-language)。

### 3.3 Circuit Mind：确定性电路生成 + Agent 审查

Circuit Mind 当前公开产品分为 ACE、AVE 和 ELIXIR：ACE 根据系统架构和工程要求生成电路选项、原理图、BOM 和分析材料；AVE 审查已有设计，对照器件数据手册、检查清单和企业规则；ELIXIR 从数据手册生成元件库条目。官方称其平台结合 Agentic AI、基于物理/确定性算法和结构化元件 Digital Twins，并接入 ECAD、器件库、供应链和企业规则。

**架构启发：**选型与设计计算应尽量采用可重复、可追溯的求解器；Agent 可以解释需求、组织资料、提出方案和定位问题。生成与审查是不同职责，应使用独立输入输出契约。器件数据模型不仅是搜索结果，还应关联引脚功能、额定参数、封装、数据手册出处、供应和企业批准状态。

以上是厂商公开的产品定位与技术主张，不等于对其算法效果的独立复现。官方资料：[Platform](https://www.circuitmind.io/platform)、[Product](https://www.circuitmind.io/product)。

### 3.4 Quilter：专用 PCB 布局优化

Quilter 的公开工作流以完整原理图和板文件为输入，要求提供板框、封装和网表；其文档说明它不生成原理图。已有预放置器件和铜可作为锁定对象，布局候选需要配置设计参数、物理约束，并经 PRC（Physics Rule Checks）审查。

**架构启发：**布局布线应是可以独立运行、独立评分、独立回滚的专用阶段。上游 Agent 提供原理图、板框、关键器件锁定、层叠和网络约束，下游布局器输出多个候选和物理规则检查结果。它与全流程 Agent 是互补关系，而非替代关系。

官方资料：[Quilter Quickstart](https://docs.quilter.ai/get-started/quickstart)、[Input board file](https://docs.quilter.ai/using-quilter/prepare-your-input-board-file)、[Physics Constraints](https://docs.quilter.ai/configuring-design-requirements/physics-constraints)。

## 4. 对 wish2pcb 当前仓库的代码建议

### P0：统一状态机与结果契约

`src/agent.js` 当前将大多数非失败执行结果包装为 `executed`，容易丢失执行器细粒度状态。建议明确跨层状态，例如：

```text
parsed → needs_clarification → validated → executing
       → schematic_verified → pcb_verified → manufacturing_exported
       → failed / verification_failed / unsupported / failed_partial_write
```

Agent、执行器、CLI 输出、`run.json` 和 `docs/acceptance.md` 使用同一状态词汇。区分“写入尝试过”“确认写入”“部分写入”“验证通过”。`schematic_verified` 不应被压成笼统的 `executed`。

### P0：定义版本化硬件规格中间表示

当前 `requirements.js` 的 `functions` 是功能名和数量，案例 A 再映射到固定电路模板。建议逐步增加版本化 IR：

- 功能块及带类型的输入/输出端口；
- 供电轨、电压/电流范围与接口协议；
- 器件实例、引脚、网络和显式 NC；
- 封装/安装形式、层数、外形、关键位置与禁布约束；
- 每个字段的来源、是否用户确认、置信/待核验状态。

模型负责把文本解析成候选 IR；确定性校验器负责判定完整性和兼容性；模板编译器负责生成设计对象。像输出电压这样的字段应按功能类别决定是否必填，不宜对所有硬件请求统一必填。

### P0：扩展网表与器件回读核验

案例 A 执行器已经校验工程身份、保存/持久化、连接检查和 DRC。后续应把预期引脚—网络映射与 EDA fresh readback 的实际网表做规范化比较，并逐项核对 NC、位号、封装和关键属性。DRC 为零只能证明某类规则没有报告问题，不能独立证明电路符合需求、器件参数正确、封装匹配或设计可投产。

### P1：形成 typed EDA action 层

将 `lceda-pro` 调用逐步包装成有类型的小动作：读取工程状态、查器件、创建/更新原理图对象、导入 PCB、设置板框、放置器件、布线、运行 fresh DRC、导出文件。每个动作应声明参数、前置状态、是否写入、返回证据和可能的部分失败状态。底层连接器负责官方 API 适配，上层工作流负责任务步骤与门槛。

### P1：增量改版使用稳定 ID、快照和 allow-list

沿用仓库已有 `compareNetlists()` 思路，但把它发展为可回读的变更事务：

- 保存修改前工程/文档 UUID、网表和关键约束快照；
- 明确允许变化的器件、网络、布局对象；
- 以稳定对象 ID 提交 patch；
- 修改后规范化对比网表和 PCB 几何；
- 越界时拒绝交付并标出部分写入状态。

PCB diff 还需覆盖坐标、旋转、板框、铜、过孔、禁布和关键间距，而不只是网表。

### P1：把器件证据做成统一模型

目前 EasyEDA 器件搜索可能有误命中，且现场 API 未必返回库存和完整额定参数。候选器件记录应保留原始字段与来源，并区分已知、缺失、冲突：MPN、制造商、引脚功能、封装/焊盘、额定值、数据手册页码、库 ID、供应状态和查询时间。筛选应 fail closed；替代器件应展示具体参数差异并等待确认。

### P1：阶段式 PCB 求解与独立验收

PCB 阶段单独接收网表、封装、板框、层叠、布局意图、锁定对象和网络级规则；调用官方布局/布线器或后续专用优化器；回读候选、走线统计、未完成连接和 fresh DRC；分别标记布局/布线/制造导出结果。不要让 LLM 直接猜铜线坐标。

### P2：运行记录和人机协作

现有 `out/agent-runs/<run-id>/` 是良好基础。长期可补充模型/CLI/编辑器版本、各阶段起止时间、输入输出摘要、对象 ID、证据索引、状态哈希、失败恢复信息和人工审批记录。对原工程改版前，显示结构化计划与变更范围；Scratch 流程则可先保持低摩擦。

### P2：外部 Agent / MCP 集成

核心 EDA 动作和状态契约稳定后，再考虑向 MCP 暴露只读工程查询、设计计划、受限写入和结果读取。MCP 作为集成层，不替代内部数据模型、权限检查、写入门槛和回读验证。

## 5. 建议的近期实施次序

| 顺序 | 交付目标 | 验收证据 |
|---|---|---|
| 1 | 统一 Agent/执行器运行状态与错误类型 | 部分写入、验证失败、未支持任务不会被误报为完成 |
| 2 | 为案例 A 定义版本化规格/电路 IR | 可机读表达器件、引脚、网络、NC、供电和约束 |
| 3 | 真实运行一次模型→校验→官方 CLI→回读 | 完整 `run.json`、工程标识、网表/DRC/持久化证据 |
| 4 | 选型候选进入模板编译链 | 每个器件选择有字段、来源、约束和拒绝理由 |
| 5 | PCB 阶段通过结构化输入输出接入 | 板框/布局/布线/fresh DRC/制造导出分别验收 |
| 6 | 在同一工程上做受控增量改版 | 前后快照、allow-list、网表和 PCB diff 可复查 |

## 6. 结论

外部产品证明了“板级 EDA Agent”不应被等同于单次 LLM 调用：Flux 强调项目上下文和多工具工作区；CELUS 强调功能块与模块库；Circuit Mind 强调结构化器件知识和确定性设计/审查；Quilter 强调专业 PCB 优化；开源项目则展示 typed action、确定性图形编译、稳定 patch、原生工具反馈和可重复基准。

对 wish2pcb，最适合的路线是**先把 EasyEDA Pro 作为确定性执行环境，把验证过的子电路作为模块库，建立统一规格 IR 与可追溯执行状态，再逐阶段扩展到 PCB 和受控改版**。先做单一闭环、把证据链跑实，再扩展 Agent 复杂度。

## 7. 来源索引

### 开源

- [easyeda-agent GitHub](https://github.com/zhoushoujianwork/easyeda-agent)
- [easyeda-agent Connector 说明](https://github.com/zhoushoujianwork/easyeda-agent/blob/main/extension/README.md)
- [Gordian GitHub](https://github.com/Gordian-EDA/agent)
- [kicad-agent GitHub](https://github.com/roboalchemist/kicad-agent)
- [PCBRouteAgent GitHub](https://github.com/chip-ai-agent/PCBRouteAgent)
- [PCBWorld GitHub](https://github.com/LGAI-Research/PCBWorld)

### 商业产品官方资料

- [Flux overview](https://docs.flux.ai/reference/copilot)
- [Flux Agent](https://docs.flux.ai/reference/flux-agent)
- [Flux MCP](https://docs.flux.ai/account/flux-mcp-server)
- [Flux PCB routing](https://docs.flux.ai/reference/route-with-flux)
- [CELUS Knowledge Base](https://www.celus.io/knowledge)
- [CELUS CUBO](https://www.celus.io/knowledge/what-is-a-cubo)
- [CELUS Design Assistant](https://www.celus.io/knowledge/design-assistant-accelerating-electronics-design-with-natural-language)
- [Circuit Mind Platform](https://www.circuitmind.io/platform)
- [Circuit Mind Product](https://www.circuitmind.io/product)
- [Quilter Quickstart](https://docs.quilter.ai/get-started/quickstart)
- [Quilter input board preparation](https://docs.quilter.ai/using-quilter/prepare-your-input-board-file)
