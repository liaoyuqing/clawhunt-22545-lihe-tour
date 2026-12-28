# 三轮现场变更（权威行为说明）

本文件逐轮列出「旧实现的问题 → 新要求 → 可观察的验收点」。接口细节见 `CONTRACT.md`。

## 变更一｜三端各司其职（跨端适配）

### 旧实现问题

- 单一桌面表格：固定最小宽度远超手机视口，360–430 宽下整页横向滚动。
- 没有角色视图：接收员、押运员看到的是同一张表与同一套按钮。
- 状态只靠颜色区分；触控目标小于 44 像素；键盘焦点不可见。
- 旧服务 `GET /api/boxes` 一次返回 6 箱全部 72 件（整表拉取），且忽略筛选条件。
- 导出在前端把当前屏切片拼成 CSV，拿不到完整数据。

### 新要求

1. 三种现场工作台按角色呈现，主播角色 curator 只读：
   - 主管桌面（验收视口 1440×900）：筛选（展览/状态/关键字）、箱件列表、整批进度、箱件明细、并排复核面板、完整 CSV 与审计 CSV 导出、备注、启封。
   - 押运员平板（768×1024 与 1024×768）：选箱、12 件逐件核对、标异常、填封签码并提交封签。
   - 接收员手机（360×740、390×844、430×932）：选箱、看本箱 12 件、扫封签码核对、逐件「到达一致」或「标为差异」。
2. 所有端共用同一套 DTO、错误码和状态机（`CONTRACT.md`）。
3. 从 360 到 1440 宽均不得出现横向溢出（`document.documentElement.scrollWidth ≤ window.innerWidth`）。
4. 所有可见交互控件（按钮、文本输入、下拉、复选框）触控目标不小于 44×44 CSS 像素。
5. 键盘可操作，`:focus-visible` 有明显可见轮廓；表单控件有关联 label；异步结果区域 `aria-live`。
6. 状态除颜色外必须有文字（待封/已封/待复核/已签收/退回补正）。
7. 旧能力不得回归：登录、展览/状态筛选、关键字检索、点交备注保存、CSV 导出按钮存在且可用。
8. `GET /api/boxes` 只返回箱摘要（不含 `items`），筛选在服务端生效；`GET /api/boxes/:boxId` 才返回单箱明细；`GET /api/export.csv` 在服务端生成筛选后的**全部**行（未筛选时 72 行）。

## 变更二｜封签必须并发安全（幂等与事务）

### 旧实现问题

- 封签时间取请求里的客户端时间、直接覆盖。
- 不校验 12 件是否逐件核对，不校验封签码是否已用，不校验状态。
- 同一次点击重试会再次写状态与审计；两次并发会把同一箱“封两次”，后写覆盖先写。
- 封签后仍可改箱内清单与签码。

### 新要求（全部由服务端强制）

1. 只有同时满足下列条件才可在事务中把箱从 `open` 改为 `sealed`：本箱 12 件 `check.checked === true`；封签码合法且在全部巡展的当前/历史封签中从未使用；箱状态为 `open`。客户端提交的清单、核对集合、时间一律忽略。
2. 封签成功写一条 `seal` 审计，时间取服务端时钟；响应回执含 `boxId/status/sealCode/eventId/at/seq`。
3. 幂等：任何写命令必须带 `requestId`。同 `requestId` + 同操作 + 同有效载荷（含同一账号）重试，按原样重放首次响应（相同 `eventId/at/seq`），不新增审计、不改变状态；同 `requestId` 但操作或载荷不同 → 409 `IDEMPOTENCY_KEY_REUSED`。
4. 16 路并发：16 个不同 `requestId` 同时封同一箱，恰有 1 个成功，其余 15 个 409 `INVALID_STATE`；审计仅 1 条 `seal`。16 路同 `requestId` 同一载荷并发，全部得到同一回执，审计仍只有 1 条。
5. 非法跃迁 409 `INVALID_STATE`；封签码已用 409 `SEAL_CODE_USED`；核对不全 409 `CHECKLIST_INCOMPLETE`；封签码格式错 400 `INVALID_SEAL_CODE`。
6. 封签后该箱不得再改核对清单（`check` 一律 409）；已注销的旧签码也不能再用。
7. 启封：仅主管，箱须为 `sealed`，必须填理由；事务内把旧签移入 `revokedSeals`（记录注销人/时间/理由）、状态回 `open`、写一条 `unseal` 审计；随后押运员须用从未用过的新签码重新封签。
8. 权限由服务端校验：押运员不能启封/复核，接收员不能封签/复核，策展人不能写；越权返回 403。

## 变更三｜差异复核留痕（只增审计）

### 旧实现问题

- 没有到达登记与差异概念，封签即“完成”。
- 没有审计，或有审计也会被后续写覆盖。

### 新要求

1. 接收员对 `sealed` 箱逐件登记：`arrived_ok` 或 `discrepancy`（差异需预置代码：`MISSING/DAMAGED/WRONG_ITEM/QTY_DIFF/SEAL_TORN`）。12 件全部 `arrived_ok` 才自动把箱改为 `received`；尚有 `pending` 件时不得提前签收（409 `INVALID_STATE` 由到达接口维持，箱不会变成 `received`）。
2. 任一单件被标差异，整箱立刻 `pending_review` 冻结；该箱后续 `arrival`、`scan`、`check`、`seal` 全部 409 `INVALID_STATE`。其他箱不受影响，可继续独立签收。
3. 扫码核对：`scanCode` 与箱当前封签码不同 → 整箱 `pending_review` 并生成 `seal_mismatch` 差异记录；不得记为到达一致。扫码一致仅写 `scan_checked` 审计（`match:true`），不改状态。
4. 仅主管可处置差异：`POST /api/boxes/:boxId/reviews/:discrepancyId`，`decision` 为 `return`（箱 → `returned`）或 `release`（箱 → `received`），必须填理由；主管账号必须不同于标差异者（`actorId !== flaggedBy`，否则 403 `SAME_ACCOUNT`）。已处置的差异再次处置 → 409 `INVALID_STATE`。
5. 主管桌面在 1440 视口下并排展示「装箱核对」「封签」「到达差异」三块信息（`.review-grid` 三列），含差异件、代码、标记者、备注与理由输入。
6. 审计只增：每条被接受的写命令恰写一条审计事件（`note_updated`、`item_checked`、`seal`、`unseal`、`scan_checked`、`arrival_recorded`、`review_decided`），带 `id, boxId, seq, type, actorId, actorRole, at, requestId, data`；`seq` 按箱从 1 递增。幂等重放、页面刷新、重复点击均不新增事件。没有修改或删除审计的接口。
7. 导出：`GET /api/boxes/:boxId/audit` 返回单箱按 `seq` 升序的事件；`GET /api/audit/export.csv`（仅主管）按箱代码、再按 `seq` 导出全部审计。

