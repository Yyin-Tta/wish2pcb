# EDA 与模型接口备注

开发者在使用官方 CLI 调试和调研时确认的事实，供开发 Agent 时参考。它们来自开发者的直接操作，不是 Agent 的运行结果。环境：JLCEDA Pro 4.1.126.e878aa07（`lceda-pro`，`D:/lceda-pro`），ONLINE 模式，Windows。

## CLI 与会话

- 常用命令：`lceda-pro doctor`、`mode query`、`session list`、`invoke --session <id> --code-file <脚本> --args '<JSON>' --timeout <ms>`。返回统一是 `{ ok, value, logs, durationMs }`；`invoke` 的 `ok: true` 只表示代码跑了，业务结果要看 `value`。
- 控制台输出在 Node 里管道捕获时是 UTF-8，其他情况下可能是 GBK。
- 需要 `origin=user` 且 `status=alive` 的会话。编辑器登录态失效时 `dmt_Project.createProject` 返回 `undefined`，重新登录后恢复。
- `dmt_Project.deleteProject(uuid)` 在一次探测中返回 `false`，没能删除临时工程。清理失败运行的方法尚未确定。

## 模型服务

- 配置的服务商拒收内嵌 PDF（`input_file.file_data` 只接受图片）。可行做法是先上传到 Files API（`POST {base}/files`，`purpose=rich_layout_recognition` 实测可用），再在请求里引用 `{ type: 'input_file', file_id }`。一份 22 页的数据手册约 2 万输入 token。
- 模型输出有波动，同一份数据手册两次提取可能一次漏掉中心焊盘。依赖模型输出的地方都要有确定性核对和反馈回路。
- 需求解析时，如果把对提问的回答直接拼在原话后面，模型会把回答里的细节当成新功能。必须明确告诉它哪些行是回答。

## 原理图

- `sch_Drc.check(strict, userInterface, includeVerboseError)` 在详细模式下返回违规数组，`type` 分 `fatalError`、`error`、`warn`。
- `ATTRMATCHCODE` 是“器件标准化”警告：器件实例的属性与供应商料号的数据不一致。`sch_SourcePrimitiveComponent.add` 并不总是带入库里的属性值（例如显示名称的公式），放置后要读回实例、与 `lib_Device.getByLcscIds` 返回的属性对齐。
- `sch_SourcePrimitiveComponent.update` 的 `properties` 是整表覆盖；传入前要剔除内部键（`Symbol`、`Device`、`Unique ID`、`Footprint` 等）。

## PCB

- `pcb_PrimitivePad.get(ids)` 取不到器件的焊盘（返回空数组），要用 `pcb_PrimitivePad.getAll()` 再按到器件锚点的距离归属。
- 回读的坐标带浮点尾差（`-470` 可能读回 `-470.00000000000006`），比较要用容差。
- DRC 对焊盘间距的判定不完全可预测：违规条目标注的间距是 0.6 mm，但一处 0.36 mm 的焊盘间隙在已验证的运行里通过了。最终以 DRC 结果为准。
- 布线前 DRC 的 `Connection Error` 组数等于待布线的网络数。
- 自动布线是作业模式：`pcb_Document.startAutoRouting({ RoutingNets, layers })`，再用 `getAutoJobStatus` 轮询。
- 板框用 `pcb_PrimitivePolyline.create('', 11, polygon, 10, false)`，图层 11 是 Board Outline Layer。
- 导出用 `pcb_ManufactureData.getGerberFile`、`getBomFile`、`getPickAndPlaceFile`；Gerber 返回的对象名字没有扩展名。

## 器件库

- `lib_Device.batchSearchDevices({ queries: [{ wd, limit }] })` 按阻值、容值之类的词搜索会返回大量无关结果；按厂商料号精确搜索能命中。结果的属性里有 `Value`、`Tolerance`、`Voltage Rating`、`Temperature Coefficient`、`Supplier Footprint`、`JLCPCB Part Class`。
- 库里的 `Datasheet` 属性是立创的数据手册页面，页面里能找到 PDF 链接。立创托管的版本可能不是厂商最新版（ESP32-C3 模组是中文 v1.5，厂商已是英文 v2.2）。
- 器件库 API 不返回库存和价格。
- 库里封装的焊盘比常见尺寸大，例如 0805 电容焊盘 1.41 × 1.35 mm，估算摆放间距时必须用实际几何。
- 按厂商料号搜索无源器件时，库里会混出没有厂商数据的通用条目（例如 `C9900126666`，属性全空）和带 `_C…` 后缀的条目。不能取第一条，要逐项核对厂商、阻值或容值、耐压、介质、封装和基础库标记。
- 已知的无源器件料号写法，以及 2026-12-10 在库里实际能选中的值（只读核对）：

  | 写法 | 规律 | 能选中 | 选不中及原因 |
  |---|---|---|---|
  | 厚声 0603 电阻 `0603WAF<代码>T5E` | 三位有效数字加 10 的幂，10 kΩ 是 `1002`，4.7 kΩ 是 `4701` | 1 kΩ C21190、4.7 kΩ C23162、10 kΩ C25804、100 kΩ C25803 | — |
  | 国巨 0603 X7R `CC0603KRX7R9BB<代码>` | 100 nF 是 `104` | 100 nF C14663 | 1 µF 是扩展库器件，不是基础库 |
  | 三星 0603 X5R `CL10A<代码>KB8NNNC` | 1 µF 是 `105` | 1 µF C15849 | 100 nF 查不到；10 µF 只有属性全空的通用条目 |
  | 三星 0805 X5R `CL21A<代码>KAYNNNE` | — | 没有验证到能选中的值 | 10 µF 只有通用条目或带后缀的条目；1 µF 查不到 |

  这些是有限的已知写法，不是通用规则。库存和价格查不到，“基础库”标记来自库里的 `JLCPCB Part Class` 属性。
