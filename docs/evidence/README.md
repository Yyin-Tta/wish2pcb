# 仍然有效的 Agent 运行证据

本目录只收由仓库里的 Agent 入口发起、在真实模型或真实 EDA 上运行、并且按 [`goals.md`](../goals.md) 的口径仍然成立的记录。会话 ID 一律写成 `[redacted]`。每个目录的 `summary.json` 说明那次运行做了什么、没有验证什么、同一需求此前失败过几次以及每次修了什么。

| 条目 | 内容 |
|---|---|
| [`case-b-prime-2026-12-10/`](case-b-prime-2026-12-10/summary.json) | 案例 B′：“ESP32-C3 + SHT30 温湿度板，ALERT 接 GPIO”。第 5 次重放从入口导出：引脚回读 109/109，原理图和 PCB 的 DRC 为 0，ALERT 与 GPIO3 在回读网表里同一个网络。前 4 次重放的失败和修复写在 `runHistory` |
| [`case-a-2026-12-10/`](case-a-2026-12-10/summary.json) | 案例 A：“USB-C 供电，3.3V，一个 LED”。第 2 次运行导出：37/37，DRC 0，LED 在网表里，3.3 V 电源轨核对通过 |
| [`case-b-2026-12-10/`](case-b-2026-12-10/summary.json) | 案例 B：“ESP32-C3 最小系统加 I2C 温度传感器”。第 1 次运行导出：111/111，DRC 0，BOM 里的 C 编号都来自器件库 |
| [`case-c-revision-2026-12-10/`](case-c-revision-2026-12-10/summary.json) | 案例 C：在一块 A 板上“把 LED 换成两个”。`before/` 是那块板交付时的记录，`revision/` 是改版的记录；`summary.json` 里有模型的声明、Agent 的改动清单和前后两次回读网表的逐网络对比。第 1 次改版留下过两条板框，不计为通过 |
| [`case-d-simulated-user-2026-12-10/`](case-d-simulated-user-2026-12-10/simulated-user/summary.json) | 案例 D：电源板没说输出电压。Agent 提问，模型扮演的用户回答，Agent 继续并导出；`replay/` 是用录下的对话做的重放，`dialogue.json` 是录下的对话 |
| [`case-f-exhausted-2026-12-10/`](case-f-exhausted-2026-12-10/summary.json) | 案例 F 的一次真实表现：同一条需求（B′ 的第 3 次重放）3 次 EDA 尝试都失败，明细每次交给模型，达到上限后如实报告，没有导出 |
| [`device-onboarding-2026-12-10/`](device-onboarding-2026-12-10/summary.json) | 器件入库的 6 个场景，含学到的条目副本 |

每个通过的运行都带着 `design-run.json`（模型每一轮的原始输出和错误、对话、完整结果）和 `agent-run/`（`run.json`、`design-ir.json`、每个 EDA 动作的输入输出、导出的 Gerber、BOM 和坐标文件）。案例 C 的改版没有另建工程，所以没有单独的 `bootstrap` 动作，记录里是 `schematic_revise`、`pcb_reset` 等动作。

这些记录都不表示电气正确，也不可投板：制造输出一律 `productionReady=false`，电气、热、机械和库存没有签核。Type-C 连接器、LED 等 Agent 自学的条目只与器件库符号核对过引脚。

2026-12-10 之前用解析入口录的两份“缺输出电压就提问”的记录已经删除：那是旧的口径，连器件自己定了供电电压的板子也会被追问，现在不再是 Agent 的行为。

开发者直接调用 CLI 的结果和模板期的运行不算 Agent 的能力，已在 2026-12-10 从仓库移除，见此前的历史提交。

新证据从 `out/agent-runs/<run-id>/` 和 `out/design-runs/<run-id>/design-run.json` 复制过来，要求见 [`acceptance.md`](../acceptance.md) 的“证据规则”。
