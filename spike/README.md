# 链路验证（spike）

2026-12-08 在嘉立创EDA专业版 4.1.126（ONLINE 模式）上用 CLI `invoke` 跑通的最小链路，作为立项“实际接入”的证据。脚本里的工程、文档 UUID 是当次运行的值，仅作记录。

| 步骤 | 脚本 | 结果 |
|---|---|---|
| 新建工程，按立创 C 编号取器件 | step1.js | `createProject`、`getByLcscIds` 返回 libraryUuid、符号、封装 |
| 建原理图/PCB/Board，放置 7 个器件 | step2.js | `sch_SourcePrimitiveComponent.add` + `sch_SourcePin.getGeometry` |
| 按网络连线，回读网表，原理图 DRC | step3.js | 网表引脚网络正确；DRC 0 error（仅“超出图框”类 warning） |
| 导入 PCB，自动布局 | step4.js | `importChanges(force)` 7 个器件；`startAutoLayout` 约 10 s 完成 |
| 板框、自动布线、PCB DRC、导出 | step5.js | 布线 3 s 完成 36 段导线；Gerber 21 KB、BOM 7 KB、坐标 7 KB |
| 根据 DRC 结果加大板框并复验 | step6.js | PCB DRC passed，0 违规（首轮发现板框距焊盘过近，自动修正） |

发现的问题：模糊搜索 `排针 2.54mm 1x2P` 首条返回的是 1x4P 排针，器件选型必须由 Agent 做规格校验。
