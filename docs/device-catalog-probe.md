# 嘉立创 EDA 器件搜索现场探测

- 时间：2026-12-08（Asia/Shanghai）
- 客户端：JLCEDA Pro 4.1.126.e878aa07，ONLINE；CLI `doctor` connected，版本匹配
- 接口：官方 `eda.lib_Device.batchSearchDevices`
- 查询词：`排针 2.54mm 1x2P 直插`，limit=5
- 返回：total=1；唯一候选 C 编号 `C2887121`，标题为“单排直插排针 1*4P 2.54mm”，符号标题 `1*4P 2.54MM`，封装/供应商封装均包含 `TH-4...`。
- 结论：该查询实际首项是 1x4P，不满足 1x2P。搜索排名或自然语言描述不能作为选型依据。
- 字段观察：搜索候选包含 `uuid`、`displayTitle`、`attributes`、`symbol`、`footprint`；料号在 `attributes['Supplier Part']`，封装可从 `attributes['Supplier Footprint']` 和 `footprint.displayTitle` 读取。针数由标题、符号和封装字段一致交叉确认。
- 未观察到：库存状态、耐压或其他电气额定值。必须保持未知，不得报告“已确认可采购/满足电气规格”。
- 详情 API：`getByLcscIds(['C2887121'])` 回读到 `uuid`、`libraryUuid`、`name`、`symbolName`、`footprintName`、`otherProperty` 等；`otherProperty['Supplier Part']` 与 `otherProperty['Supplier Footprint']` 可作为对应字段。此回读仍未提供库存证明。

## 可复现只读命令

先从 `lceda-pro session list` 取 `status=alive` 的 session ID。原始只读查询脚本：[`../scripts/probe-device-search.js`](../scripts/probe-device-search.js)。

```powershell
lceda-pro invoke --session SESSION_ID --code-file scripts/probe-device-search.js --args '{"query":"排针 2.54mm 1x2P 直插","limit":5}'
```

集成 Node 选型命令：[`../scripts/select-device.js`](../scripts/select-device.js)，会将实时结果送入同一硬约束筛选器：

```powershell
npm run eda:select -- --session SESSION_ID --pin-count 2 --query "排针 2.54mm 1x2P 直插"
```

2026-12-08 实跑结果：要求针数 2 返回 `no_match`、exit 2（候选明确为 4 针）；要求针数 4 返回 `needs_verification`、exit 3（针数匹配但库存未知）。均未选料、未写工程。CLI 输出为 Unicode-escaped JSON，避免 Windows 控制台编码破坏中文；JSON 消费方会自动还原。

验证范围仅限本次客户端、在线账号和查询结果，不代表其他版本、搜索词、库权限或库存查询行为。
