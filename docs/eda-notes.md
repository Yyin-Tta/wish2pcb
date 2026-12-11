# EDA 与模型接口备注

开发者在使用官方 CLI 调试和调研时确认的事实，供开发 Agent 时参考。它们来自开发者的直接操作，不是 Agent 的运行结果。环境：JLCEDA Pro 4.1.126.e878aa07（`lceda-pro`，`D:/lceda-pro`），ONLINE 模式，Windows。

## CLI 与会话

- 常用命令：`lceda-pro doctor`、`mode query`、`session list`、`invoke --session <id> --code-file <脚本> --args '<JSON>' --timeout <ms>`。返回统一是 `{ ok, value, logs, durationMs }`；`invoke` 的 `ok: true` 只表示代码跑了，业务结果要看 `value`。
- 控制台输出在 Node 里管道捕获时是 UTF-8，其他情况下可能是 GBK。
- 需要 `origin=user` 且 `status=alive` 的会话。编辑器登录态失效时 `dmt_Project.createProject` 返回 `undefined`，重新登录后恢复。
- 登录正常时 `createProject` 也见过返回 `undefined` 而工程其实已经建出来的情况（2026-12-10，Agent 的一次真实运行）。`doc api` 写明返回值是 `string | undefined`，所以调用之后要按友好名回读确认。
- `invoke` 的代码运行在编辑器的命令空间里，不是渲染页面：有 `eda` 和 `__CLI__`，没有 `document`，也没有 `Function`。可以用 `String(eda.dmt_Project.deleteProject)` 读到一个方法的实现。
- `getAllProjectsUuid` 偶尔会列出一些 `getProjectInfo` 读不到（返回 `undefined`）的 UUID，工程树刷新后消失。判断工程是否存在以 `getProjectInfo` 为准。它自己也会偶尔返回 `undefined`（文档写的是数组），隔 1.5 秒再读就正常；直接对它做 `for…of` 会抛一个与此无关的 `TypeError: Cannot read properties of undefined (reading 'Symbol')`。

## 工程的建立、复用和清理（2026-12-10 确认）

- **这个客户端删不了工程。** `dmt_Project.deleteProject` 在 4.1.126 里的实现是 `deleteProject(t){return!1}`：不发任何请求，恒返回 `false`，没有可以满足的前置条件。`modifyProjectFriendlyName`、`modifyProjectDescription`、`modifyProjectCollaborationMode`、`moveProject` 是同样的桩，`copyProject` 是空函数。`doc api` 把这些方法都标成 `isAsync: false`，在这个构建里这就是桩的标志。`dmt_SourceProject`、`dmt_SourceBoard` 等的方法一律抛 `UNSUPPORTED`，`dmt_Workspace` 只能列出和切换，会话里唯一的扩展是三维渲染用的 Common Extension，`doc external` 在这个窗口不可用。所以文档里的接口没有一个能删工程。
- **工程里的文档可以删。** `deleteBoard(name)` 返回 `true` 但只解除板子和原理图、PCB 的关联，文档要再用 `deleteSchematic(uuid)`、`deletePcb(uuid)` 各自删除；之后 `createSchematic()` 在没有板子的工程里可以直接创建。删除前先关掉这些文档的标签页（标签页 ID 是 `文档UUID@工程UUID`）。
- **新工程的结构。** 打开一个空工程时编辑器自动建好 `Board1`，里面有一张空的 `Schematic1` 和一块空的 `PCB1`。`createSchematic()` 建出来的原理图不属于任何板子（`parentBoardName` 为空），要用 `createBoard(schematicUuid, pcbUuid)` 和新建的 PCB 关联，板子名形如 `Board1_1`。
- `dmt_Folder.createFolder` 是真实的 RPC，但一次探测中返回了 `undefined`，原因没有查清。

Agent 的做法（`scripts/eda/bootstrap-scratch-schematic.js`、`wipe-project-documents.js`、`delete-project.js`）：一次运行的每次尝试都写进同一个临时工程；失败的尝试只删除自己这次建的文档，把工程交还成空的状态；放弃时仍然调用 `deleteProject` 并回读确认，在这个客户端上如实报告“工程仍在”；失败的运行留下的空工程由下一次运行复用，所以临时工程不会越积越多。只有名字符合 `wish2pcb <标签> <8 位> ` 的工程会被复用或删除，判定写在编辑器脚本里。换到能删工程的客户端版本后不需要改代码。

## 模型服务

- 配置的服务商拒收内嵌 PDF（`input_file.file_data` 只接受图片）。可行做法是先上传到 Files API（`POST {base}/files`，`purpose=rich_layout_recognition` 实测可用），再在请求里引用 `{ type: 'input_file', file_id }`。一份 22 页的数据手册约 2 万输入 token。
- 模型输出有波动，同一份数据手册两次提取可能一次漏掉中心焊盘。依赖模型输出的地方都要有确定性核对和反馈回路。
- 需求解析时，如果把对提问的回答直接拼在原话后面，模型会把回答里的细节当成新功能。必须明确告诉它哪些行是回答。
- **模型会照抄提示里列出的选项**。提示里把内部系列名（`0603|X5R`）当成“可选系列”列给它，它就把这个字符串填进封装字段，5 轮都改不回来。给模型看的选项要用它能填的写法，解析也要容忍“封装 + 介质”这样的写法。
- 模型偶尔输出不是有效 JSON 的内容（一次运行的布局第 1 轮）。这种输出按一轮失败处理，把错误反馈回去即可。
- 同一句需求每次重放，模型的设计都不一样：5 次重放 B′，ALERT 接过的 GPIO 有 GPIO0 和 GPIO3，I2C 用的引脚、nRESET 的处理（上拉或悬空）也不相同。所以依赖模型输出的地方都要有确定性核对。

## 原理图

- `sch_Drc.check(strict, userInterface, includeVerboseError)` 在详细模式下返回违规数组，`type` 分 `fatalError`、`error`、`warn`。
- `ATTRMATCHCODE` 是“器件标准化”警告：器件实例的属性与供应商料号的数据不一致。`sch_SourcePrimitiveComponent.add` 并不总是带入库里的属性值（例如显示名称的公式），放置后要读回实例、与 `lib_Device.getByLcscIds` 返回的属性对齐。
- `sch_SourcePrimitiveComponent.update` 的 `properties` 是整表覆盖；传入前要剔除内部键（`Symbol`、`Device`、`Unique ID`、`Footprint` 等）。
- **图幅**（2026-12-10 用 DRC 量的）：新建原理图的图纸约为 1170 × 800 mil，器件包围盒比引脚端点再宽 10–30 mil。文档里没有读取图幅的接口，也没有设置图幅的接口（4.1.126 的 `doc api` 里搜 sheet、图纸、Paper、PageSetup 都没有结果；`TMSheet` 只是图页的 META 行）。原理图 DRC 的 `OBJECTOUTSIDESHEET`（`warn`）就是器件出了图纸；两个器件的引脚重合报 `OVERLAPPIN`（`fatalError`）。`sch_Document.checkComponentOverlaps()`（4.1.118 起）能列出疑似重叠的器件，返回 `overlaps` 和 `uncheckedComponents`。`sch_Document.autoLayout(props?)`（beta）可以让编辑器给器件自动布局，参数里可以给网表和位号到器件类型的映射；Agent 没有用它，符号的位置由 Agent 自己排。
- `lib_Symbol.getGeometry` 给出的引脚坐标是引脚的连接端点。给每个引脚画一段引线时，相邻符号的引线不能碰到，否则网络会连错；回读能发现这种错误。

## 改版：在已有工程上原地修改（2026-12-10 确认）

- `sch_Netlist.getNetlist('JLCEDA')` 返回的每个器件带 `props.Designator`、`props['Supplier Part']` 和 `pinInfoMap`（键是引脚，值里有 `number` 和 `net`，没连的引脚 `net` 为空字符串）。读网表要先把图页打开。
- `sch_SourcePrimitiveComponent.get({ …identity, designator })` 可以按位号查到器件，返回 `primitiveId`、坐标、属性和引脚。
- `sch_SourcePrimitiveComponent.remove({ …identity, primitiveId, withWires: true })` 删除器件并连带删除它的引线；之后用同一个位号重新放置没有问题。
- 没有改动的器件不删不放，它们的引脚网络回读出来和改版前一致。
- PCB 用 `pcb_Document.importChanges(schematicUuid, true)` 同步器件的增减，已有的板子关联不变。走线、过孔、板框、净空区用各自的 `getAll()` 加 `delete([...])` 清掉后，摆放、板框、布线、导出和新建时一样。

- **用 Source 接口画的导线不会随工程保存。** `sch_SourcePrimitiveWire.add({ line, net })` 写入的导线在同一次会话里读得到，网表和 DRC 也对；工程一旦被重新打开（切到别的工程再切回来），图页上只剩器件，导线和导线上的网络名都没有了。器件、器件属性和 NC 标记（`sch_SourcePin.setNoConnect`，是引脚自身的属性）都能保存。用画布接口 `sch_PrimitiveWire.create([[x1, y1, x2, y2]], net, null, null, null)` 画的导线能保存，网络名也在。画布接口要求图页已打开并激活（`openDocument`、`waitForDocumentReady`、`activateDocument`、`waitForAllDocsConsistent`），返回对象的 `getState_Net()` 是它实际采用的网络名。2026-12-10 之前交付的板子（包括模板期的）原理图都是这样丢线的，当时只在同一次会话里回读过，所以没有发现。
- **网络名一律是大写。** 用画布接口画导线时传 `nRESET`、`alert`、`Sda`、`3v3`，返回的导线和网表里是 `NRESET`、`ALERT`、`SDA`、`3V3`；`I2C_SCL` 不变（2026-12-10 在一个空的临时工程里试的，试完已删除）。所以模型写的小写网络名不能直接拿去和回读比较。Agent 在设计数据进入校验之前把网络名统一成大写；两个名字只差大小写时当成同一个网络，打回给模型。
- **画布接口会偶发拒绝创建导线**，抛 `create failed!`，而且在画布重新稳定之前一直拒绝后面的导线。2026-12-10 一次 34 根导线的真实流程里，前 4 到 8 根成功，之后全部失败；画线前多等 1.5 秒没有用。失败后等 `waitForAllDocsConsistent`、重新 `activateDocument`、再等 1 秒后重试，34 根全部成功，总共只重试了 1 次。Agent 的画线因此带重试（最多 5 次），重试次数记进动作输出（`wiresRetried`）。
- **“重新打开同一个工程”不会从存储重新加载**：关掉图页标签再 `openProject` 同一个工程，没保存的导线仍然在。要确认板子保存住了，必须先切到另一个工程再切回来。Agent 用运行开始时窗口所在的工程作为这个“另一个工程”，所以失败的运行会把窗口放回原处。
- **删完文档之后立刻 `openProject` 另一个工程，偶尔会被拒绝**（返回 `false`；2026-12-11 一次真实运行里出现，当时的文档已经删掉了）。Agent 把窗口恢复最多试 3 次，每次隔 1.5 秒；仍然不行就在动作输出里记下 `windowRestoreError`，不算清空失败。
- 切换工程之后立刻读网表，如果板子的导线已经丢了，读到的结果是所有引脚都未连接，等再久也不会变。
- **工程树只认窗口当前打开的工程。** 窗口停在别的工程上时，`dmt_Schematic.getSchematicInfo` 查另一个工程里的原理图返回 `undefined`，`getAllSchematicsInfo()` 只列出当前工程的原理图；`openProject` 加 `waitForReady` 之后才读得到（2026-12-10 在一次真实的改版上遇到，随后只读地试过）。对一个工程做任何读取之前，先打开它。
- `createPcb` 之后立刻 `getPcbInfo`，新 PCB 偶尔还没有出现在工程树里（2026-12-10 当天约 80 次运行里 1 次）。隔 1.5 秒再读就有了，Agent 的回读最多试 5 次。

## PCB

- `pcb_PrimitivePad.get(ids)` 取不到器件的焊盘（返回空数组），要用 `pcb_PrimitivePad.getAll()` 再按到器件锚点的距离归属。
- 回读的坐标带浮点尾差（`-470` 可能读回 `-470.00000000000006`），比较要用容差。
- PCB DRC 违规条目里 `minDistance` 和 `clearance` 的单位是 10 mil（`IPCB_DrcViolation` 的文档写明换算成 mil 要乘 10），`position` 是 mil。已记录的运行里默认规则 `copperThickness1oz` 的 `clearance` 是 `0.59843`，即约 6 mil。早先把 0.6 当成了毫米，由此得出“判定不可预测”的结论是错的：一处 0.36 mm（14 mil）的焊盘间隙通过，是因为它大于 6 mil。最终仍以 DRC 结果为准。
- DRC 条目的 `obj1`、`obj2` 是图元 ID。焊盘的 ID 是器件的 `primitiveId` 加上焊盘自己的短 ID（如 `8fa62d54e54e0a29` + `e15`），短 ID 在不同器件上重复，必须整体匹配。`pcb_PrimitiveComponent.getAll()` 返回的器件带 `pads[]`，每项有 `padNumber`、`net`、`primitiveId`（短 ID）。未布通的焊盘报 `No Connection`。
- 原理图 DRC 的详细结果（`ISCH_DrcError`）是 `{ type, rule, primitives: [{ designator, name, primitiveId, sheet }], net }`，常见规则有 `CHECKFLOATPIN`、`ATTRMATCHCODE`、引脚方向冲突（如 `IN-IN`）。
- 布线前 DRC 的 `Connection Error` 组数等于待布线的网络数。
- 自动布线的结果自己也可能有 DRC 违规：2026-12-10 的一次真实运行里，布线完成后有 4 处走线与过孔间距 4.68 mil，小于 5.98 mil 的规则。把明细交给模型重排布局后消失。
- **净空区要写成板上的规则区域**，自动布线器才会绕开它。`pcb_PrimitiveRegion.create(12, 多边形, [5, 6, 7, 8], 名称, 10, false)`：12 是所有层（`EPCB_LayerId.MULTI`），规则 5/6/7/8 是禁止布线、填充、覆铜、内电层（`EPCB_PrimitiveRegionRuleType`），多边形可以用和板框一样的 `['L', …]` 路径写法。只做事后几何检查时，模组天线端的接地焊盘会让布线器在天线净空区里走 28 条 GND 线；建成规则区域后是 0 条。
- **规则区域不能带“禁止元件”（规则 2）**：模组本体包含天线，天线净空区从天线焊盘上方开始，模组必然落在里面，DRC 会报一条 `otherClearance`（`Other Spacing`，`Prohibited Region` 与 `Device`，位置在区域的一个角上），任何布局都过不了。器件不进净空区由 Agent 的几何检查保证。
- 自动布线是作业模式：`pcb_Document.startAutoRouting({ RoutingNets, layers })`，再用 `getAutoJobStatus` 轮询。
- 板框用 `pcb_PrimitivePolyline.create('', 11, polygon, 10, false)`，图层 11 是 Board Outline Layer。**板框折线没有网络**（读回的 `net` 是 `null`），所以按网络名过滤的 `pcb_PrimitivePolyline.getAll('', 11)` 永远返回空数组。要找板框，得用不带参数的 `getAll()` 再按 `getState_Layer() === 11` 筛。原有脚本里“已有板框就拒绝覆盖”的检查因此从未生效；2026-12-10 第一次真实改版就留下过两条重合的板框（DRC 不报，因为两条完全一样）。
- 导出用 `pcb_ManufactureData.getGerberFile`、`getBomFile`、`getPickAndPlaceFile`；Gerber 返回的对象名字没有扩展名。

## 器件库

- `lib_Device.batchSearchDevices({ queries: [{ wd, limit }] })` 按阻值、容值之类的词搜索会返回大量无关结果；按厂商料号精确搜索能命中。结果的属性里有 `Value`、`Tolerance`、`Voltage Rating`、`Temperature Coefficient`、`Supplier Footprint`、`JLCPCB Part Class`。
- 库里的 `Datasheet` 属性是立创的数据手册页面，页面里能找到 PDF 链接。立创托管的版本可能不是厂商最新版（ESP32-C3 模组是中文 v1.5，厂商已是英文 v2.2）。
- 器件库 API 不返回库存和价格。
- 库里封装的焊盘比常见尺寸大，例如 0805 电容焊盘 1.41 × 1.35 mm，估算摆放间距时必须用实际几何。
- 按厂商料号搜索无源器件时，库里会混出没有厂商数据的通用条目（例如 `C9900126666`，属性全空），同一个料号还会返回扩展库和基础库两个条目。不能取第一条，要逐项核对厂商、阻值或容值、耐压、介质、封装和基础库标记。
- **真实基础库料号在库里的名称带 `_C编号` 后缀**，例如 C15850 的名称是 `CL21A106KAYNNNE_C15850`，而它的 `Manufacturer Part` 属性是干净的 `CL21A106KAYNNNE`。按名称精确比较会把真实料号当成杂项条目排除掉，早先“10 µF 选不到”就是这个原因。
- 已知的无源器件料号写法，以及 2026-12-10 在库里实际能选中的值（只读核对）：

  | 写法 | 规律 | 能选中 | 选不中及原因 |
  |---|---|---|---|
  | 厚声 0603 电阻 `0603WAF<代码>T5E` | 三位有效数字加 10 的幂，10 kΩ 是 `1002`，4.7 kΩ 是 `4701` | 1 kΩ C21190、4.7 kΩ C23162、10 kΩ C25804、100 kΩ C25803 | — |
  | 国巨 0603 X7R `CC0603KRX7R9BB<代码>` | 100 nF 是 `104` | 100 nF C14663 | 1 µF 是扩展库器件，不是基础库；10 µF 查不到 |
  | 三星 0603 X5R 50 V `CL10A<代码>KB8NNNC` | 1 µF 是 `105` | 1 µF C15849 | 100 nF 查不到；10 µF 只有属性全空的通用条目 |
  | 三星 0603 X5R 10 V `CL10A<代码>KP8NNNC` | 10 µF 是 `106` | 10 µF C19702 | — |
  | 三星 0805 X5R `CL21A<代码>KAYNNNE` | 10 µF 是 `106` | 10 µF C15850 | 1 µF 查不到 |

  这些是有限的已知写法，不是通用规则。库存和价格查不到，“基础库”标记来自库里的 `JLCPCB Part Class` 属性。Agent 选电容时要求耐压不低于它所接网络最高电压的 2 倍（MLCC 在直流偏压下容值下降），没有指定介质时接受 X5R、X7R 一类，不接受 Y5V。电阻的功耗没有校验。
