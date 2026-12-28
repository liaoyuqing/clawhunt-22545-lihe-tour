# AC3 独立复核报告（只读）

- 复核基准：`taskbook/TASK.md`、`CHANGES.md`、`CONTRACT.md`、`ACCEPTANCE.md` 第 2 节，`verifier/checks/` 测试源码、`verifier/run.ts`、`harness.ts`、`soak.ts`、`rubric.json`、`review-independence.md` 及三份 proof/证据日志。
- 复核边界：未读取参考解与初始工程源码；未运行服务或测试；未改动除本文件外的任何文件。实际判定体 `suite.ts` 与 `lib/*` 不在授权可读范围，故其断言只能通过 proof 与入口引用间接核对。

## 结论：需修正

总体质量较高：HTTP 断言细密，8 个反例各有对应的真实失败点，2 个正解在 AC4 中均全过，rubric 达 58 条。但存在三项必须先处理的问题：实际执行套件与授权可审的检查源码脱节；UI 判定依赖未写入验收锚点的 `data-ready` 属性，可能误拒合规实现；性能检查 P02 未纳入 rubric 映射。另有幂等、视口功能、键盘与性能口径等中低风险缺口。

## 一、严重问题

1. **【高】实际执行套件与可审源码不一致，checks/ 疑似未接线。** `run.ts:7` 引入 `./suite`，`run.ts:61` 调用 `suite.runFull()`/`runGate()`；检索显示 `suite.ts` 内直接定义了 `L01-login`（109 行）、`P01-first-interactive`（592 行）等检查，而 `checks/` 四个文件只导出 `buildFullHttpChecks`、`buildGateHttpChecks`、`buildUiChecks`、`buildLegacyChecks`，整个 `verifier/` 无任何模块引用这些构建器（检索无命中）。proof 中检查 id/名称为 `L01-login`、`C03-ui-desktop` 等，与 `checks/` 注册的 `auth-login-logout`、`ui-layout-1440x900-supervisor` 等完全不同；proof 的 P01 详情（`app-shell[data-ready]` 实测 453ms）也不同于 `checks/ui.ts` 的“三次中位数”详情。结论：本次允许读取的 `checks/` 很可能不是 AC3 53/53 的实际来源，真正判定逻辑在不可审的 `suite.ts`。这使“逐条覆盖、漏测、弱断言”的复核无法闭环。修正：让 suite 直接消费 `checks/` 构建器作为唯一事实源并重跑取证，或将 `suite.ts` 纳入复核范围并删除冗余副本。
2. **【高】UI 锚点超出 ACCEPTANCE 第 4 节，存在误拒合规实现的风险。** 文档只约定 `[data-testid="app-shell"]` 与 `data-role`，未约定 `data-ready`；但 `checks/ui.ts:25/380/424` 及 proof P01 详情、gold 与等价实现的 UI 流程都硬性等待 `[data-ready="true"]`，C03–C14、P01 均受影响。同类超出：`ui.ts:429` 用未文档化的 `#filter-tour/#filter-status/#filter-q` 判定筛选可用；`ui.ts:308/329/350` 用 `getByLabel('复核理由')`、`getByLabel('启封理由')`，而验收只给 `review-reason`/`unseal-reason` 测试锚点；`ui.ts:90/94/227/264` 要求每件按钮可访问名以“标为差异/到达一致 + 件码”完整匹配，文档只写按钮文案。修正：把这些属性、id、label 文案、可访问名规则补入 ACCEPTANCE 第 4 节，或改为文档已有的 label/button/testid 定位。
3. **【中】rubric 与检查映射不闭合。** `proof/AC3-results.json` 共 53 项检查（含 `P02-soak` 通过），rubric 58 条引用 52 个 id，唯一未被任何 rubric 引用的是 `P02-soak`；`run.ts:68` 对 `checkIds="ALL"` 还显式排除 P02，R58 的 id 清单亦不含 P02。结果是 ACCEPTANCE 第 2 节 E.26 的性能检查不影响 `allYes`。修正：增加覆盖 P02 的 rubric 条目并把 P02 纳入 R58 或总判定。

## 二、中低风险问题（按严重度）

4. **【中】幂等判定集中在封签路径（以可读 checks 为准，suite 是否同样待确认）。** `http-gate.ts:89–129`、`http-full.ts:393/460` 只对 seal 做成功回放；note/check/unseal/scan/arrival/review 没有同键同载荷成功回放、没有 4xx 失败不入幂等记录后可修正重试、没有同操作异箱的 409 断言。一个只为 seal 实现幂等键的服务端可通过全部可读检查，却违反 CONTRACT §1“所有写命令”。涉及 S07/S08/D13 与 R32/R33。
5. **【中】设备矩阵只有部分视口验证完整功能。** 验收要求 768 与 1024 平板均能 12 件核对并封签、360/390/430 手机均能看清单、扫码、登记到达/差异；但 `checks/ui.ts` 中功能流程仅在 768（`ui-escort-768-check-seal`）与 360（`ui-receiver-360-scan-discrepancy`、`ui-receiver-isolation-360`）执行，1024（C06）与 390/430（C08/C09）只做布局/触控/可访问性断言；proof 的 C10 名称写“390”，而可读 checks 源码只为 390/430 提供布局检查。390 或 430 下差异按钮被样式隐藏、点击失效等缺陷不会被发现。
6. **【中】键盘可完成任务的断言缺失或过弱。** `ui.ts:58–71` 仅按 Tab 检查首个 ≥2px outline，且找不到时只要样式表存在任意 `:focus-visible` outline 规则即通过，不能证明实际焦点可见；全文件无 Enter/Space 激活完成任一流程。R22 却答“键盘焦点可见且可操作”。另 `checkToastAria` 只验证 toast 节点静态存在且带 aria-live，未在异步反馈出现时验证。
7. **【中】首屏性能口径需固化且证据不可重算。** 可读 `ui.ts:415–436` 以 `goto(domcontentloaded)` 返回时刻为起点，只计到 `data-ready`，漏掉导航请求、响应、HTML 解析等首部耗时，且用会话恢复的 reload 代替“登录后主界面出现”；若实际 suite 采用同一实现，则“导航→可交互”可能高于 2500ms 仍被放过。proof 只保存最终值 453ms，未保存起点定义与多次样本，无法重算；R56/P01 应统一“导航起点”口径并留原始样本。
8. **【中低】压测的“写”负载只是固定幂等重放。** `soak.ts:35–49` 中 10% 请求是向已封箱提交同一 `replayBody` 的封签重放，其余全是读；没有新的状态变更写、事务写、并发冲突写或 409 分支。P02 39291 次请求、P95 350.3ms 的通过结果不能充分代表“30 并发读写”的写路径性能。
9. **【低】复核面板内容断言偏弱。** `ui.ts:289–316` 只断言三个子面板各含“核对/封签/差异或到达”关键词、`.review-grid` 为三列及按钮可用，未断言 CHANGES 第 3 轮要求的差异件、差异代码、标记者、备注在面板中展示，也未断言 `review-reason` 测试锚点存在；C11/R21 的覆盖偏名称化。
10. **【低】rubric 个别问题缺少对应断言或口径冲突。** R25 问“封签码格式非法**或缺失**返回 400 INVALID_SEAL_CODE”，可读检查仅测非法格式（`http-gate.ts:55–58`、`http-full.ts:329–331`），无缺失用例；而 CONTRACT §5 把“缺字段”归为 BAD_REQUEST，需统一口径。R12 问主管桌面具备导出入口，但映射的 C03 不检查两个导出按钮（由 C14 覆盖）。
11. **【低】触控尺寸只在页面初始态测量。** `layoutCheck` 选中的是 box-a/box-e 等静态页面，`review-panel` 出现后的“退回补正/放行签收/复核理由”、toast 等条件可见控件未做 ≥44×44 断言；`checkTouchTargets` 也未纳入链接或自定义 role 控件。
12. **【低】部分契约分支未被黑盒覆盖。** `actorId !== flaggedBy` 的 SAME_ACCOUNT 与“同箱其余 open 差异一并结案”无检查；在仅接收员可标差异、仅主管可复核的角色矩阵下二者几乎不可达，建议在验收文档说明不可测，或提供可构造场景。另：登出只验证被注销 token 失效、未验证其他会话仍有效；非法 JSON 请求体（CONTRACT §5 BAD_REQUEST）未测；`arrival_recorded` 的 data 未做精确键集合断言，服务端多写字段不会被发现。

## 三、AC4 与证据对照

- 8 个反例：AC4 显示 8/8 被拒，失败点 N1→G1（越权返回非预期 403）、N2→G2（重放变 409）、N3→G3（未核对仍 200）、N4→G4（回执沿用客户端时间）、N5→G5（手机差异按钮不可见）、N6→G6（封签后 check 仍 200）、N7→G7/G8（11 件即 received）、N8→G8（签收后丢失 seal 审计），与 ACCEPTANCE §3 对应表一致，且给出具体失败详情而非仅退出码，判据可执行。
- 2 个正解：AC4 中 A、B 均 52/52、退出码 0；B 无 rubric 明细。AC3 的参考解为 53/53（含 P02-soak，`p95=350.3ms`、`5xx=0`、rubric 58/58、首屏 453ms），而 AC4 两正解均为 52 项均无 P02 记录，故“等价实现全过完整门禁”尚未包含性能压测项。
- 反例门禁 id（`G1-authz`…`G8-audit-append`）与可读 `http-gate.ts` 注册的 `gate-perm-receiver-review` 等 id 不同，再次印证实际门禁由 `suite.ts` 而非 `checks/` 产生，问题 1 成立。
- `evidence/checks/ac-states.log`：gold 六个视口 `scrollWidth=innerWidth`、768/1024/360/390/430 的 `smallTargets=0`，1440 复核三列；旧版 390 溢出 `scrollWidth=1240` 的对照成立。该日志只证明布局取证，不证明各视口功能流程。

## 四、分项判定

- ①覆盖：登录/退出、摘要/筛选/明细、备注、72 行 CSV、审计 CSV、角色矩阵、封签校验与 16 路并发、码唯一/注销、到达 11/12、扫码、冻结隔离、复核 release/return、终态、审计 seq/字段/只增/无改写路由、CSV 转义、六视口布局与触控、可访问性、P01/P02 均有对应项；缺口见问题 4–12。
- ②黑盒依赖：在可读的 `checks/`、`run.ts`、`harness.ts`、`soak.ts` 内未发现导入参考解/初始工程源码，仅通过 HTTP DTO、错误码、状态机与 DOM 观察判定；`harness.ts` 以子进程构建/启动被测应用（`buildServer/startApi/startWeb`），属于黑盒方式。但 `suite.ts`、`lib/core`、`lib/http` 不在可读范围，且检查源码未接线，M01 的独立性结论只能视为作者自证，不能由本次复核独立确认。
- ③反例/正解判据：见第三节；反例与正解门禁可执行，唯等价实现缺 P02 证据。
- ④rubric：58 条、全部为是/否问句，满足 ≥50；52 个默认检查均被至少一条引用、无悬空 id；但 P02 未映射，且有 R12/R22/R25 口径不一致。
- ⑤综合：结构性问题 1–3 修正前，AC3 不能判为完全可接受。第 4–12 项属于可读 `checks/` 源码反映的缺口或弱断言；因实际执行体 `suite.ts` 未在授权范围，需先按问题 1 对齐套件，才能确认这些缺口是否同样存在于 AC3 的实际判定中。
