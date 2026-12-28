# 独立黑盒 verifier｜箱件封签点交台

本目录是 22545 题包的独立验证套件：只依据 `taskbook/CONTRACT.md`、`taskbook/CHANGES.md`、`taskbook/ACCEPTANCE.md` 与种子规格，从 HTTP 外部行为与三个视口的浏览器交互判分。**不导入参考解服务端源码，不读取参考解内部存储或字段结构，不绑定其集合/表名。**

## 1. 运行

在仓库根目录安装依赖并构建被测应用（`npm ci`、`npm run build`），然后：

```bash
# 完整验证参考解（52 项检查 + 58 条 rubric）
npm run verify -w verifier -- --app ../reference-solution --out ../proof/AC3-results.json

# 追加 30 并发、5 分钟压测（写 evidence/perf-soak.json）
npm run verify -w verifier -- --app ../reference-solution --out ../proof/AC3-results.json --soak-seconds 300

# 同一 verifier 跑等价实现：Web 用参考解前端，函数服务换成命令账本实现
npm run verify -w verifier -- --app ../reference-solution --api-app ../verifier/opposition/alt-command-ledger --out ../proof/alt-command-ledger-results.json

# 验证旧版 starter（预期大量失败，用作出题起点的反向证据）
npm run verify -w verifier -- --app ../starter-workspace --out ../proof/starter-verifier.json

# 反例门禁（8 份变异体，只跑 G1–G8 门禁检查）
npx tsx run.ts --app ../reference-solution --api-app <变异体目录> --gate --out <结果文件>
```

参数（在 `verifier/` 目录下执行 `tsx run.ts` 时同名）：

| 参数 | 默认 | 说明 |
|---|---|---|
| `--app` | `../reference-solution` | Web（SvelteKit）应用目录；若未构建，会自动构建 |
| `--api-app` | 同 `--app` | 函数服务目录（便于替换后端实现做等价/变异验证） |
| `--out` | `../proof/AC3-results.json` | 结果 JSON，同时写同名 `.log` |
| `--base-port` | `19450` | 函数服务端口为该值，Web 为其 +1；每次运行使用独立临时数据目录 |
| `--gate` | 关 | 只跑 G1–G8 门禁检查，用于 8 份反例拒绝判定 |
| `--soak-seconds` | `0` | 大于 0 时追加压测；300 即 5 分钟 |
| `--no-web` | 关 | 只跑 HTTP 类检查（无浏览器） |

退出码：`0` 全部通过且 rubric 全为是；`1` 存在失败检查或基础设施失败；`2` 验证器自身基础设施异常（会写 `infrastructureError`）。

依赖：`playwright-core` 1.66.1、`tsx`、`typescript`。浏览器选择顺序：`VERIFIER_BROWSER` 指定的可执行文件 → Playwright 本地缓存 Chromium → 系统 Edge/Chrome。没有可用浏览器时浏览器类检查失败，HTTP 类检查仍运行。

## 2. 文件

| 文件 | 作用 |
|---|---|
| `run.ts` | 入口：构建、启动函数服务与 Web、启动浏览器、运行套件、输出 JSON 与 rubric |
| `suite.ts` | 检查注册与断言（本包核心） |
| `lib/core.ts`、`lib/http.ts`、`lib/harness.ts` | 共享工具：断言、CSV、黑盒 HTTP 客户端、进程与浏览器启动；`suite.ts` 只经这些工具访问被测系统 |
| `harness.ts`、`soak.ts` | 进程/浏览器基础设施入口与 30 并发压测 |
| `rubric.json` | 58 条是/否 rubric，每条映射到具体检查 ID |
| `review-independence.md` | 独立性、复核过程、结果与已知限制的声明 |
| `opposition/` | 8 份变异反例定义、等价实现（命令账本）、门禁脚本 |

## 3. 检查清单（52 项）

| 组 | 检查 ID |
|---|---|
| 独立性与元检查 | `M01-independence`（验证器源码不含参考解服务端导入） |
| 旧功能回归（8） | `L01-login`、`L02-logout`、`L03-box-summaries`、`L04-server-filters`、`L05-box-detail`、`L06-note`、`L07-export-csv`、`L08-curator-readonly` |
| 跨端与权限（2 个 HTTP + 12 个浏览器） | `C01-summary-no-items`、`C02-role-matrix`、`C03-ui-desktop`、`C04-ui-tablet-768`、`C05-ui-tablet-functional`、`C06-ui-tablet-1024`、`C07-ui-phone-360`、`C08-ui-phone-390`、`C09-ui-phone-430`、`C10-ui-phone-flow`、`C11-ui-review`、`C12-ui-a11y`、`C13-ui-legacy-filter-note`、`C14-ui-legacy-export` |
| 封签并发与幂等（14） | `S01-seal-format`、`S02-checklist-incomplete`、`S03-check-permissions`、`S04-check-all`、`S05-seal-success`、`S06-server-time`、`S07-idempotent-replay`、`S08-idempotent-conflict`、`S09-seal-code-used`、`S10-concurrent-distinct`、`S11-concurrent-same`、`S12-locked-after-seal`、`S13-unseal`、`S14-revoked-code-reuse` |
| 到达差异、复核与只增审计（14） | `D01-arrival-partial`、`D02-arrival-complete`、`D03-terminal-state`、`D04-scan-mismatch`、`D05-review-release`、`D06-scan-match`、`D07-discrepancy-freeze`、`D08-isolation-receive`、`D09-review-return`、`D10-audit-seq`、`D11-audit-immutable`、`D12-audit-csv`、`D13-replay-after-state`、`D14-audit-reload-no-add` |
| 性能与交互（2） | `P01-first-interactive`（Chromium 预热后登录到主界面可交互 ≤ 2500ms）、`P02-soak`（30 并发 5 分钟，0 个 5xx 且接口 P95 ≤ 1200ms；仅 `--soak-seconds > 0` 时加入） |

标准完整运行（不含压测）为 52 项；加 300 秒压测为 53 项。

## 4. Rubric

`rubric.json` 共 58 条，是/否问题，覆盖：旧功能回归、跨端、触控与无溢出、可访问性、封签事务与权限、幂等与并发、启封与签码唯一、到达与差异隔离、复核与账号分离、只增审计与导出、来源与环境。每条给出 `checkIds`；检查全部通过才记 `yes`，结果写入输出 JSON 的 `rubric.items`。`checkIds: "ALL"` 在运行时展开为本次实际执行的全部检查：启用 `--soak-seconds` 时包含 `P02-soak`，未启用时只包含当时执行的 52 项。

## 5. 门禁模式（`--gate`）

只运行 8 项与反例一一对应的检查：`G1-authz`、`G2-idempotent`、`G3-checklist`、`G4-server-time`、`G5-phone-diff-visible`、`G6-locked-after-seal`、`G7-no-premature-receive`、`G8-audit-append`。反例只要在对应门禁上出现真实失败即判定被拒绝；`opposition/run-opposition.mjs` 负责准备 8 个变异目录、运行门禁、汇总 `REJECT_8/8; ACCEPT_2/2`。

## 6. 说明

- 验证器不读取参考解源代码；`M01-independence` 在运行时检查本验证器源码不含对参考解服务端的导入。
- 运行产物（截图、JSON、日志）落在 `proof/` 与 `evidence/`；每次运行使用临时数据目录，不修改仓库内种子或业务数据。
- 本机没有真实 GCP/Firestore，验证对象是 Functions Framework + 本地事务存储；真实云端行为不在本验证器范围（详见根 `README.md`）。
