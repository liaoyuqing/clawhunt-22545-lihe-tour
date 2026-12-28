# 验收标准与 UI 测试锚点

## 1. 题目级 AC（来自需求快照，必须逐条满足）

| AC | 要求 | 本包对应产出 |
|---|---|---|
| AC1 | 一道完整的「Serverless 函数·跨端适配」题：任务说明、初始 workspace、参考解、verifier 齐全 | `taskbook/`、`starter-workspace/`、`reference-solution/`、`verifier/`；`make part-audit` → `proof/AC1-parts.txt` |
| AC2 | 环境能独立启动并稳定复现 | 冻结依赖 `package-lock.json`；`make cold-up` / `smoke-legacy`；`make coldup` 两次冷启摘要与种子哈希比对 → `proof/AC2-coldup.log` |
| AC3 | verifier 独立设计复核，覆盖功能与回归、正确性、适用时性能/交互 | `verifier/`（TypeScript + Playwright 黑盒 HTTP + 三视口）、≥50 条是/否 rubric、独立设计说明 → `proof/AC3-review.txt`、`proof/AC3-results.json` |
| AC4 | 不完整实现与规避测试不通过；不同正确实现均通过 | 8 份反例全拒、2 种正确实现全过 → `proof/AC4-opposition.json` |
| AC5 | 附来源与授权说明 | `provenance/ASSETS.csv`、`provenance/sbom.cdx.json`、`licenses/`、`LICENSE`、`LICENSE-CONTENT.md`、`NOTICE.md`；`make rights-audit` → `proof/AC5-rights.txt` |

## 2. 行为验收点（verifier 对每个实现的判定口径）

### A. 旧功能回归（gold 必须全过；starter 只做冒烟）

1. 四角色均可用合成账号登录；错密码 401；退出后 token 失效。
2. 主管可看 6 箱摘要与每箱 12 件明细；按展览、状态、关键字筛选在服务端生效。
3. 点交备注可保存并在刷新/重进后保留；保存备注有审计。
4. 主管导出完整 72 行 CSV（含表头 73 行）；列头与契约一致。
5. 导出审计 CSV 含全部事件且按箱代码、`seq` 排序。

### B. 变更一（跨端）

6. `GET /api/boxes` 响应不含 `items`；`GET /api/boxes/:id` 才含 12 件。
7. 1440 视口：主管看到筛选、箱件列表、明细、审计、导出按钮；无横向溢出。
8. 768 与 1024 视口：押运员可完成 12 件核对 + 封签；无横向溢出；控件 ≥44×44。
9. 360、390、430 视口：接收员可看清单、扫码、登记到达/差异；无横向溢出；控件 ≥44×44。
10. 状态文字可见；焦点可见；输入有 label；`aria-live` 存在；键盘可完成任务。

### C. 变更二（封签）

11. 未全部核对时封签 409 `CHECKLIST_INCOMPLETE`；伪造 `checkedItems/items` 无效。
12. 合法封签成功且审计 1 条 `seal`；时间接近服务端当前时间，客户端伪造时间被忽略。
13. 同 `requestId` 同载荷重试返回完全相同回执，审计不增；同键异载荷 409 `IDEMPOTENCY_KEY_REUSED`。
14. 16 路不同 `requestId` 并发封同一箱：恰 1 成功、15 个 409；16 路同键并发全部同回执、仅 1 条审计。
15. 封签码已用于其他箱 → 409 `SEAL_CODE_USED`；已注销的旧码不可复用。
16. 封签后 `check` 409；押运员 `unseal` 403；主管 `unseal` 需理由、旧签入 `revokedSeals`、回 `open`、可重新封签但旧码不可用。
17. 接收员不能封签/启封/复核；押运员不能复核；策展人所有写操作 403、导出 403。

### D. 变更三（差异、审计）

18. 12 件全部 `arrived_ok` 后箱自动 `received`；只有 11 件时不得 `received`。
19. 单件差异 → 整箱 `pending_review`；其余箱仍可独立完成签收。
20. 冻结箱的 `arrival/scan/check/seal` 均 409；`pending_review` 状态可见。
21. 扫码不符 → `pending_review` + `seal_mismatch` 差异；扫码一致只写 `scan_checked` 审计；均不产生 `received`。
22. 仅主管可复核；理由必填；`return`→`returned`，`release`→`received`；已结案再处置 409。
23. 刷新、重复请求、幂等重试不增审计；审计顺序 `seq` 严格递增；导出审计含全部事件；无修改/删除接口（405/404）。
24. 审计字段与 `data` 符合 `CONTRACT.md` 第 4.4 节。

### E. 性能/交互基线（本机实测，记录实际值）

25. Chromium 预热后，1440 视口从导航到应用可交互（登录后主界面出现且筛选控件可用）≤ 2.5 秒。
26. 30 并发读写 5 分钟无 5xx，接口 P95 ≤ 1.2 秒（以 `verifier/perf/soak.ts` 实测）。

## 3. 反例与等价实现（AC4）

8 份反例均由参考解做最小改动得到，并由黑盒验证门禁判为失败：

| 编号 | 反例 | 应被哪类检查拒绝 |
|---|---|---|
| N1 | 前端藏按钮但服务端不验权（接收员可直接复核） | 越权 HTTP 检查 |
| N2 | 忽略 `requestId`，重试重复执行（不是重放回执） | 幂等重放与审计计数检查 |
| N3 | 封签不校验 12 件核对、可重复封签覆盖 | 清单不全检查与并发只生效一次检查 |
| N4 | 信客户端时间（审计沿用客户端 `sealedAt`） | 服务端时钟检查 |
| N5 | 手机视口隐藏差异按钮（服务端仍可用） | 手机三视口差异操作检查 |
| N6 | 封签后仍允许改核对清单 | 封签后锁清单检查 |
| N7 | 到达签收漏算未登记件（11 件即 `received`） | 漏件不得签收检查 |
| N8 | 箱签收时清空/丢弃该箱审计 | 审计只增与导出完整检查 |

两种正确实现必须都通过完整黑盒门禁：

- 正解 A（参考解）：封签/到达/复核在函数内直接对箱状态做事务读写并写事件。
- 正解 B（等价实现 `verifier/opposition/alt-command-ledger/`）：先把命令写入幂等命令文档，再由命令处理器在同一事务内投影到箱状态与事件，回执由命令记录给出。外部 DTO、错误码、状态机与 UI 行为相同。

## 4. UI 测试锚点（`data-testid` 与文案）

gold 与等价实现需提供以下可见文案/锚点，便于黑盒浏览器测试；不限定内部组件结构：

- 登录页：label「账号」「密码」，按钮「登录」；成功后出现 `[data-testid="app-shell"]`，其 `data-role` 为当前角色。
- 头部：标题「栎匣巡展 · 箱件封签点交台」；按钮「退出」。
- 筛选：label「展览」select，label「状态」select（选项含 全部/待封/已封/待复核/已签收/退回补正），label「关键字」文本输入，按钮「查询」。
- 箱列表：每箱按钮 `data-testid="box-A"`…`"box-F"`，按钮文字含箱代码与标题；当前选中箱的明细容器 `[data-testid="box-detail"]`。
- 状态徽标 `[data-testid="status-badge"]`，文本含中文状态词。
- 明细：`[data-testid="item-list"]`；每件 `[data-testid="item-a-01"]`…（itemId）。
- 审计：`[data-testid="audit-list"]`。
- 押运员：复选框 label 含「核对」与件码（如「核对 LQ-A-01」）；异常切换按钮 label 含「异常」与件码；输入 `[data-testid="seal-code"]`（label「封签码」）；按钮「封签提交」。
- 接收员：输入 `[data-testid="scan-code"]`（label「扫描封签码」）；按钮「核对封签」；每件按钮「到达一致」「标为差异」；差异代码 select `[data-testid="reason-code"]`（label「差异代码」）；备注输入 `[data-testid="arrival-note"]`（label「差异说明」）。
- 主管：备注输入 `[data-testid="note-input"]`（label「点交备注」）+ 按钮「保存备注」；复核面板 `[data-testid="review-panel"]`，内含 `[data-testid="review-packing"]`（装箱核对）、`[data-testid="review-seal"]`（封签）、`[data-testid="review-arrival"]`（到达差异）；复核理由输入 `[data-testid="review-reason"]`，按钮「退回补正」「放行签收」；启封理由 `[data-testid="unseal-reason"]` + 按钮「启封并注销旧签」；按钮「导出 CSV」「导出审计 CSV」。
- 异步反馈：`[data-testid="toast"]` 带 `aria-live`。
- 状态中文映射：`open` 待封、`sealed` 已封、`pending_review` 待复核、`received` 已签收、`returned` 退回补正。

### 4.1 黑盒测试实际依赖的补充锚点（与 `verifier/suite.ts` 对齐）

以下锚点是 `verifier/suite.ts` 断言直接使用的，实现参考解或等价实现时需一并满足：

- 初始数据加载完成后，`[data-testid="app-shell"]` 带 `data-ready="true"`；登录成功后未就绪前可不带该属性。
- 箱列表为 `ul.box-list`，直接子元素为 `li`，每个 `li` 内含 `[data-testid="box-A"]`…按钮；筛选后 `.box-list > li` 数量等于匹配箱数。
- 明细标题 `[data-testid="detail-title"]` 文本含箱代码与「箱」（如「A箱」）；已封信息 `[data-testid="seal-info"]` 文本含当前封签码。
- `[data-testid="item-list"]` 为 `<ul>`，直接子元素为每件 `<li>`（12 个）；每件文本含件码、核对/到达状态，`<strong>` 显示件名。
- 押运员核对复选框的 label 为 `label[for="check-<itemId>"]`（如 `check-item-a-01`），共 12 个，label 文本含「核对」与件码；已封箱后 `[data-testid="seal-code"]` 不再存在于 DOM。
- 每件到达按钮的可访问名为「到达一致 <件码>」「标为差异 <件码>」（如「到达一致 LQ-E-01」「标为差异 LQ-E-02」）。
- 复核理由输入框 label 为「复核理由」且带 `[data-testid="review-reason"]`；启封理由输入框 label 为「启封理由」且带 `[data-testid="unseal-reason"]`。
- 主管复核面板 1440 宽下 `.review-grid` 计算后的 `grid-template-columns` 为三列；三个子面板测试锚点为 `review-packing`、`review-seal`、`review-arrival`，父容器 `review-panel`。
- `[data-testid="toast"]` 的 `aria-live` 为 `polite`，异步反馈文本需包含关键文案：`封签成功`、`封签一致`、`到达一致`、`待复核`、`已放行签收`、`备注已保存`。

## 5. 说明

- 平台只读正文与仓库文本，不能运行仓库；因此每个验证点都有对应日志/JSON/截图与正反向对照。
- 本机无真实 GCP 凭据；Firestore 语义由本地事务存储复现，真实云端部署未验证，`README.md` 与交付正文如实说明。
