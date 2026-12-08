# Case A PCB setup (CLI-only)

1. Confirm the local official JLCEDA Pro CLI is `lceda-pro 4.1.126.e878aa07`; run `lceda-pro doctor` and `lceda-pro session list`.
2. Confirm the alive session is the wish2pcb scratch project, UUID `428dffc97d9740a5bf231c1316a5a94b`. Never target an unknown user project.
3. Create/associate the PCB and import schematic components:
   `lceda-pro invoke --session SESSION_ID --code-file scripts/create-case-a-pcb-scratch.js --timeout 120000`
4. Re-read PCB components/pads, run PCB DRC for baseline, and save evidence:
   `lceda-pro invoke --session SESSION_ID --code-file scripts/verify-case-a-pcb-import.js --timeout 120000`

Current target: Board `Board1_1`, SCH `a6886891c3c67c8e`, PCB `b3ef3aa6bcb58b13`.

On 2026-12-08 the eight candidate component placements were applied through the official canvas API and re-read. Evidence: `docs/evidence/case-a-pcb-placement-2026-12-08.json` and identity-checked `docs/evidence/case-a-pcb-readback-2026-12-08.json`.

A provisional 1000 × 1000 mil (25.4 × 25.4 mm) rectangular outline was then created through the locally documented `PCB_PrimitivePolyline.create` API on the active `Board Outline Layer` (layer id 11), with project/board identity checks and fresh polyline readback. Evidence/script: `docs/evidence/case-a-pcb-outline-2026-12-08.json`, `scripts/create-case-a-provisional-outline.js`. It contains the current component anchors and USB-C through-hole pad centers, but its relation to the connector shell, receptacle opening, insertion envelope, and enclosure is **not** mechanically signed off.

The documented job-based autorouter was run on all six named nets (`GND`, `VBUS`, `CC1`, `CC2`, `+3V3`, `LED_A`) across enabled top/bottom signal layers. It completed, saved, and generated 68 track segments plus 1 via. Fresh post-save readback re-ran detailed DRC: **0 total violations in all groups**, including Connection Error 0. Pre/post evidence is in `docs/evidence/case-a-pcb-routing-attempt-2026-12-08.json`; independent fresh readback is `docs/evidence/case-a-pcb-routed-readback-2026-12-08.json`; editor-rendered screenshot and metadata are `docs/evidence/case-a-pcb-routed-2026-12-08.png` and `docs/evidence/case-a-pcb-screenshot-2026-12-08.json`.

Gerber ZIP, BOM CSV, and pick-and-place TSV were exported by the official manufacturing-data APIs and checked for expected files/8 placements. They are in `out/case-a-provisional/`; manifest: `docs/evidence/case-a-provisional-exports-2026-12-08.json`. These are explicitly workflow-validation drafts. Do **not** fabricate from them until USB-C board-edge/mating fit, all component mechanical keepouts, supply/electrical limits, capacitor derating, thermal margin, inventory, and production review are completed. A clean PCB DRC establishes rule/connectivity results for this candidate geometry only; it is not mechanical or electrical design signoff.

The official JLCEDA footprint for C55111723 was cross-checked against the LAILAN supplier drawing rev A: 30/30 checks pass for signal-pad spans, row spacing, mounting-hole spans, and pad sizes. See `docs/evidence/case-a-usbc-mechanical-audit-2026-12-08.json`. This validates those land-pattern dimensions only, not assembly fit or connector edge placement.


## 2026-12-08 几何包围盒复核

再调用官方 `LIB_Footprint.getGeometry` 读取当前工程库中 8 个 PCB 封装的本体/整体 bbox，并按实板位姿转换到全局坐标。8/8 的 full bbox 均落在候选板框内；USB-C J1 的板框顶部 full-bbox 余量为约 286.3 mil。数据在 `docs/evidence/case-a-board-containment-2026-12-08.json`。这只是矩形包络容纳检查，不能推导插口朝向或板边配合。另，当前 PCB 实例的 J1 没有绑定 3D 模型 UUID（同一份检查记录）；因此不能声称已做 3D 外壳装配验证。

官方封装查询还保存了 footprint render PNG 与原始 efoo 源：`docs/evidence/case-a-usbc-live-footprint-2026-12-08.png`、`.efoo.json`，geometry bbox 摘要见同名 `.json`。API 的 `getGeometry(..., 'project')` 读取的是当前工程库副本，避免把工程副本误当成系统库原件。由于机械图只给推荐焊盘几何而当前器件未绑定 3D 模型，插座开口面到板边的准确关系仍待结合供应商侧视图/装配方式人工判读；本轮不自动移动插座或重新做一块未经确认的机械定版板。
