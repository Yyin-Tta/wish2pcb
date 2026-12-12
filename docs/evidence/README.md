# 仍然有效的 Agent 运行证据

本目录只收由仓库里的 Agent 入口发起、在真实模型或真实 EDA 上运行、并且按 [`goals.md`](../goals.md) 的口径仍然成立的记录。会话 ID 一律写成 `[redacted]`。每个目录的 `summary.json` 说明那次运行做了什么、没有验证什么、同一需求此前失败过几次以及每次修了什么。

| 条目 | 内容 |
|---|---|
| [`case-b-prime-2026-12-10/`](case-b-prime-2026-12-10/summary.json) | 案例 B′：“ESP32-C3 + SHT30 温湿度板，ALERT 接 GPIO”。第 10 次运行从入口导出，取自 2026-12-10 最后一次修改之后的 Agent：引脚回读 113/113，原理图和 PCB 的 DRC 为 0，ALERT 与模组的 GPIO3 在回读网表里同一个网络，17 个器件的符号排成 3 行。前 9 次运行的失败和修复，以及 2026-12-11 的回归运行（第 11 次），写在 `runHistory` |
| [`case-a-2026-12-10/`](case-a-2026-12-10/summary.json) | 案例 A：“USB-C 供电，3.3V，一个 LED”。第 7 次运行导出：37/37，DRC 0，LED 在网表里，3.3 V 电源轨核对通过。前 6 次运行写在 `runHistory` |
| [`case-b-2026-12-10/`](case-b-2026-12-10/summary.json) | 案例 B：“ESP32-C3 最小系统加 I2C 温度传感器”。第 2 次运行导出：111/111，DRC 0，BOM 里的 C 编号都来自器件库 |
| [`case-c-revision-2026-12-10/`](case-c-revision-2026-12-10/summary.json) | 案例 C：在一块 A 板上“把 LED 换成两个”，再“把 LED 换回一个”。`before/` 是那块板交付时的记录，`revision/` 和 `removal/` 是两次改版的记录；`summary.json` 里有模型的声明、Agent 的改动清单和前后两次回读网表的逐网络对比。第 5 次运行删回去之后的网表与 `before/` 逐网络相同 |
| [`case-d-simulated-user-2026-12-10/`](case-d-simulated-user-2026-12-10/simulated-user/summary.json) | 案例 D：电源板没说输出电压。`simulated-user/`：Agent 提问，模型扮演的用户回答，Agent 继续并导出；`replay/` 是用录下的对话做的重放，`dialogue.json` 是录下的对话；`replay-two-rail/` 是另一段对话的重放，用户在那段里要“5V 和 3.3V 两路”，`dialogue-two-rail.json` 是那段对话 |
| [`case-e-device-learning-2026-12-10/`](case-e-device-learning-2026-12-10/charger-board/summary.json) | 案例 E：“USB-C 供电的单节锂电池充电板”。第 3 次运行导出：引脚回读 44/44，原理图和 PCB 的 DRC 为 0。可用器件里没有充电 IC 和电池连接器，Agent 当场到器件库里找到并读了数据手册学会。`charger-board/` 是运行的记录，`summary.json` 的 `deviceLookups` 是找器件的经过，`learned-entries/` 是学会的两个条目，`device-runs/` 是两次器件入库的记录。前两次运行如实失败，原因和修复写在 `runHistory` |
| [`case-g-output-current-2026-12-11/`](case-g-output-current-2026-12-11/buck-board/summary.json) | 案例 G（补充，不在立项书里）：“USB-C 供电，输出 3.3V 2A 的稳压板”。第 3 次运行导出，取自 2026-12-11 最后一次修改之后的 Agent：引脚回读 52/52，原理图和 PCB 的 DRC 为 0，“输出电流 2 A”核对到稳压器数据手册里的 2000 mA。目录里唯一的稳压器只有 500 mA，Agent 当场学会了一个 2 A 的降压稳压器和一个电感；第一个电感入库没通过，候选清单反馈给模型后换了一个。`buck-board/`、`learned-entries/`、`device-runs/` 的含义同案例 E。第 1 次运行被模型绕过了核对，不计为通过，经过写在 `runHistory` |
| [`case-h-named-part-2026-12-11/`](case-h-named-part-2026-12-11/asked-the-user/summary.json) | 案例 H（就是案例 E 里“找不到满足规格的器件”的那一半）：“输出 3.3V 3A 的线性稳压板，稳压器用 SOT-23-5 封装”，这句话做不到。`asked-the-user/` 计入证据：Agent 没有自己换器件，而是问用户，给出两个可选方案，模型扮演的用户选了换成开关降压稳压器，需求随之更新，然后才设计并导出（52/52，DRC 为 0）。`silent-substitution/` 是同一句话在修改之前的运行，不计为通过：Agent 没有守住，交付了一块不是用户要的板子 |
| [`wish-square-002-2026-12-11/`](wish-square-002-2026-12-11/summary.json) | 开源广场需求的试点：一个工程（MP4560 降压模块）的三档需求，加上 L1 在用户坚持最高输入 36 V 时的一块板，共四次运行，都从入口导出（43/43、43/43、47/47、75/75，原理图和 PCB 的 DRC 为 0，需求核对和重新打开核对通过）。提问由录下的对话重放回答，扮演用户的是另一个模型（qwen3.8-flash）。`L0/`、`L1/`、`L2/`、`L1-36v/` 各是一次运行的记录，带 `dialogue.json`。36 V 那块板和另外三块板上的部分无源器件来自扩展库（当天傍晚起允许）。`summary.json` 的 `runHistory` 是当天此前各轮的经过，每一轮之间都改过 Agent：输出没有端子、3.3 V 接在 Type-C 上、输入只有 5 V 的受电口这三次假通过都在其中，不计为通过 |
| [`case-f-exhausted-2026-12-10/`](case-f-exhausted-2026-12-10/summary.json) | 案例 F 的一次真实表现：同一条需求（B′ 的第 3 次重放）3 次 EDA 尝试都失败，明细每次交给模型，达到上限后如实报告，没有导出。这次运行没有导出板子，不受导线缺陷影响 |
| [`device-onboarding-2026-12-10/`](device-onboarding-2026-12-10/summary.json) | 器件入库的 6 个场景，含学到的条目副本 |

每个通过的运行都带着 `design-run.json`（模型每一轮的原始输出和错误、对话、完整结果）和 `agent-run/`（`run.json`、`design-ir.json`、每个 EDA 动作的输入输出、导出的 Gerber、BOM 和坐标文件）。案例 C 的改版没有另建工程，所以没有单独的 `bootstrap` 动作，记录里是 `schematic_revise`、`pcb_reset` 等动作。

## 导线缺陷和之后的重跑

2026-12-10 之前的运行（A 第 2 次、B 第 1 次、B′ 第 5 次、C 第 2 次、D 第 3 次和第 1 次重放）都导出过，但原理图导线是用 Source 接口画的，不会随工程保存。那些记录已经从本目录移除，它们的经过保留在各案例 `summary.json` 的 `runHistory` 里，`earlierEvidence` 一段说明了这件事。

之后计入的 11 次通过运行（A、B、B′、C 两次、D 三次、E 一次、G 一次、H 一次）都由 Agent 在导出后把工程切到另一个工程再切回来，重新读网表、跑原理图 DRC 和 PCB DRC，结果记在 `summary.json` 的 `checks.reopened`。每个 `summary.json` 的 `agentVersion` 写明那次运行取自哪个版本的 Agent：G 和 H 取自 2026-12-11 上午最后一次修改之后，其余取自当时的 Agent。2026-12-11 傍晚，在拿开源广场的工程当需求之后改过的 Agent 上，10 次固定案例的回归（A、B、B′、C 的加器件和删器件、D 两次、E、G、H）全部导出，记在各案例 `summary.json` 的 `runHistory` 里，不计入证据。

这些记录都不表示电气正确，也不可投板：制造输出一律 `productionReady=false`，电气、热、机械和库存没有签核。Type-C 连接器、LED 等 Agent 自学的条目只与器件库符号核对过引脚。每个 `summary.json` 的 `notVerified` 列出了那次运行没有验证的事项。

2026-12-10 之前用解析入口录的两份“缺输出电压就提问”的记录已经删除：那是旧的口径，连器件自己定了供电电压的板子也会被追问，现在不再是 Agent 的行为。

开发者直接调用 CLI 的结果和模板期的运行不算 Agent 的能力，已在 2026-12-10 从仓库移除，见此前的历史提交。

新证据从 `out/agent-runs/<run-id>/` 和 `out/design-runs/<run-id>/design-run.json` 复制过来，要求见 [`acceptance.md`](../acceptance.md) 的“证据规则”。
