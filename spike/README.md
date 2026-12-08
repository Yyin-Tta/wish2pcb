# 链路验证（spike）

2026-12-08 在嘉立创EDA专业版 4.1.126（ONLINE 模式）上用 CLI `invoke` 跑通的 API/工程处理链路试验。脚本里的工程、文档 UUID 是当次运行的值，仅作记录，不得作为后续工程目标。

> **重要限制：该 spike 不是案例 A 的电气设计，也不是可制造性签核。** 连接器通过“排针 2.54mm 1x2P 直插”模糊搜索获得，真实误命中可能是 1x4P；电路使用 AMS1117-3.3 和陶瓷输出电容，minimum-load 与电容稳定性尚未满足数据手册审查。参见 [`../docs/case-a-design-review.md`](../docs/case-a-design-review.md)。

| 步骤 | 脚本 | 结果 |
|---|---|---|
| 新建工程，按立创 C 编号取器件 | step1.js | `createProject`、`getByLcscIds` 返回 libraryUuid、符号、封装 |
| 建原理图/PCB/Board，放置 7 个器件 | step2.js | `sch_SourcePrimitiveComponent.add` + `sch_SourcePin.getGeometry` |
| 按网络连线，回读网表，原理图 DRC | step3.js | 网表引脚网络记录；DRC 0 error（仅“超出图框”类 warning）；不代表电气设计审查通过 |
| 导入 PCB，自动布局 | step4.js | `importChanges(force)` 7 个器件；`startAutoLayout` 约 10 s 完成 |
| 板框、自动布线、PCB DRC、导出 | step5.js | 布线 3 s 完成 36 段导线；Gerber 21 KB、BOM 7 KB、坐标 7 KB |
| 根据 DRC 结果加大板框并复验 | step6.js | PCB DRC passed，0 违规（首轮发现板框距焊盘过近，自动修正） |

发现的问题：模糊搜索 `排针 2.54mm 1x2P` 首条曾返回 1x4P 排针；应由硬约束拒绝。该 spike 只验证工具链能执行，制造文件成功导出不代表网络/器件/电气选择适合案例 A。
