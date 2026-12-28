# 对独立复核的回应与处置（2026-12-28）

复核原文：`verifier/review-independent-agent.md`（独立上下文的只读复核，结论“需修正”）。以下是交付代理的处置记录；原文保留不改。

## 已处置

1. **可审源码与实际执行体一致**：删除未接线的 `verifier/checks/` 冗余草稿（4 个文件，均为早期构建器草稿）。实际执行体是 `verifier/suite.ts` + `verifier/lib/*`，`run.ts` 只引用 `suite`；`suite.ts` 注册的检查 ID 与 `proof/` 中 52/53 项完全一致。`M01-independence` 仍在运行时检查 verifier 源码不含被测应用导入。
2. **UI 锚点补齐**：把 `suite.ts` 实际断言的 `data-ready`、`.box-list`、`label[for="check-<itemId>"]`、`.review-grid` 三列、`seal-info`、`detail-title`、逐件按钮可访问名、复核/启封理由 label、toast 文案与 `aria-live` 补入 `taskbook/ACCEPTANCE.md` 第 4.1 节；不再存在只写在测试里的隐式锚点。
3. **P02 纳入 rubric 映射**：`run.ts` 对 `checkIds: "ALL"` 改为展开本次运行实际执行的全部检查；启用 `--soak-seconds` 时 R58 包含 `P02-soak` 并计入 `allYes`，未启用时 R58 只覆盖 52 项。rubric 仍为 58 条。整改后已重跑完整套件（含 300 秒压测）并更新 `proof/AC3-results.json` 与 `proof/AC3-results.log`。

## 保留的验证边界（如实披露，不再改动）

- 幂等重放/冲突的完整断言以封签路径为主（S07/S08/D13）；其余写接口（备注、核对、启封、扫码、到达、复核）由功能、状态与审计计数检查覆盖，但没有逐一做同键重放断言。仅给封签做幂等的实现可能通过。
- 1024、390、430 视口做布局、触控、可访问性与可见性检查；完整的 12 件核对→封签在 768 视口执行，完整的扫码→到达→差异→复核流程在 360 视口执行（390 有差异按钮可见与冻结流程检查）。
- 键盘断言覆盖 Tab 焦点可见与 Enter 打开箱件，不做纯键盘全流程。首屏 P01 口径是“预热后登录→主界面 data-ready”，起点为导航的 `domcontentloaded`；压测写负载是固定幂等封签重放加读请求，不覆盖新的状态变更写。
- `SAME_ACCOUNT` 与“同箱其余 open 差异一并结案”在单一角色矩阵下黑盒不可达，未构造；非法 JSON 请求体、登出后其他会话仍有效等分支未单独断言。
- 因此“所有正确实现均通过”只对本契约与公开 UI 锚点成立；实现方若偏离契约（例如使用不同文案/结构），需先按 `taskbook/ACCEPTANCE.md` 对齐。

## 结论

高严重度的 3 项（冗余可审副本、隐式 UI 锚点、P02 映射）已处理；中低风险项作为验证边界如实保留，并同步写入交付正文与 `work/22545/REVIEW.md`。
