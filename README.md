# 栎匣巡展：箱件封签点交台 —— Serverless 函数 · 跨端适配题包

一道可离线复现的专家题：把旧桌面「点交簿」升级为三端工作台（主管桌面 / 押运员平板 / 接收员手机），以 Serverless HTTP 函数在事务内保证逐箱清点、封签并发幂等、到达差异复核与只增审计。选题、馆名、6 箱 72 件标本、账号与全部数据均为原创合成。

## 仓库结构

| 路径 | 内容 |
|---|---|
| `taskbook/` | 任务书 `TASK.md`、三轮变更 `CHANGES.md`、接口契约 `CONTRACT.md`、验收点与 UI 锚点 `ACCEPTANCE.md` |
| `starter-workspace/` | 初始 workspace：可启动的旧桌面点交簿（SvelteKit 2 + Functions Framework + 本地事务存储），保留登录/筛选/备注/导出与真实待解缺陷 |
| `reference-solution/` | 参考解（gold）：满足全部三轮变更与契约的完整工程 |
| `verifier/` | 独立黑盒 verifier：HTTP 功能与回归、Playwright 三视口交互、rubric；`verifier/opposition/` 含 8 份变异反例与 1 份等价正确实现（命令账本架构） |
| `provenance/` | `ASSETS.csv`（资产作者/日期/来源/许可/可训练/可衍生/哈希）、`sbom.cdx.json`（CycloneDX） |
| `licenses/` | 依赖许可原文（`packages/`）、总表与说明 |
| `proof/` | 每个 AC 的真实命令输出、测试结果 JSON 与核对结论 |
| `evidence/` | 三视口截图、状态文本日志、首屏实测、压测结果 |
| `run-logs/` | 干净克隆后的安装、类型检查、构建、验证、门禁命令与退出码实录 |
| `scripts/`、`tool/`、`Makefile` | 种子生成、溯源/审计脚本与跨平台任务入口 |

## 技术栈与运行方式（如实说明与本机限制）

- **服务端**：TypeScript + `@google-cloud/functions-framework`，目标函数名 `api`，CJS 构建产物由 Functions Framework 加载；对应 Cloud Functions v2 的 Node HTTP 函数模型。
- **数据**：本地持久化事务存储（`DATA_DIR/store.json`）。单进程互斥串行事务、写前克隆、成功后原子落盘；幂等记录、审计与业务状态在同一次提交中持久化，模拟 Firestore 事务的原子读改写语义。
- **前端**：SvelteKit 2（Svelte 5、TypeScript、`adapter-node`，SPA 模式）；`/api/*` 经 SvelteKit 服务端路由反向代理到函数服务。
- **本机没有真实 GCP 凭据**：题包**不**连接真实 Firestore、Firebase Auth 或云端 Functions；登录是函数内的合成账号会话，数据是本地事务存储。真实云端部署、真实 Firestore 事务与 Firebase Auth 未在本包验证，这是与 Cloud 生产环境的明确差异。
- 运行时不依赖外网；仅 `npm ci` 需要访问 npm 仓库。

## 环境要求

- Node.js 20 或更高（本包在 Node 20.20.2 与 Node 22.22.2 下实测，见 `run-logs/`）。
- npm（随 Node 提供）；根目录 `npm ci` 会一次安装三个 workspace 的依赖。
- Playwright 浏览器：`playwright-core` 1.66.1 优先使用缓存中的 Chromium；若没有，verifier 会回退系统 Edge/Chrome，也可用环境变量 `VERIFIER_BROWSER` 指定浏览器可执行文件。
- GNU make（可选）：可以直接使用 `node tool/task.mjs <目标>` 代替所有 make 目标。

## 安装与启动

```bash
npm ci
npm run build                 # 构建 reference-solution 与 starter-workspace（函数 + SvelteKit）
```

方式一（一条命令起函数服务与 Web，清空数据目录并自动灌种子；常驻直到 Ctrl+C）：

```bash
node tool/task.mjs cold-up
# 或：make cold-up
# 设置 COLD_UP_EXIT_AFTER_READY=1 可在打印 COLD_UP_OK 后自动退出（证据脚本用）
```

方式二（分别启动，端口与地址用环境变量指定）：

```bash
cd reference-solution
PORT=8085 DATA_DIR=.data node scripts/start-api.mjs      # 函数服务，健康检查 /api/health
# 另开终端：
PORT=4173 API_BASE_URL=<函数服务地址> ORIGIN=<Web访问地址> node build
```

演示账号与口令见 `taskbook/TASK.md` 第 4 节（全部为合成数据）。

## 常用任务与证据入口

| 命令（`make <目标>` 或 `node tool/task.mjs <目标>`） | 作用 | 预期输出 / 证据 |
|---|---|---|
| `part-audit` | AC1 题包齐套审计 | `PARTS_OK ...` → `proof/AC1-parts.txt` |
| `coldup` | AC2 首次冷启 → 写备注 → 重启验证持久化 → 清卷重建，两次 API 摘要与种子哈希比对 | `COLDUP_OK ...` → `proof/AC2-coldup.log` |
| `smoke-legacy` | AC2 旧版冒烟并取证旧缺陷（整表 72 行、筛选、备注持久化、只导出当前屏 12 行、手机溢出） | `SMOKE_LEGACY_OK ...` → `proof/AC2-smoke-legacy.log` |
| `verify` | AC3 完整黑盒验证（HTTP + 三视口 Playwright + rubric；默认对参考解） | `proof/AC3-results.json`、`proof/AC3-results.log`（`proof/AC3-review.txt` 为设计复核结论） |
| `verify -- --app starter-workspace --out proof/starter-verifier.json` | 同一 verifier 对旧版的预期失败取证 | `proof/starter-verifier.json` |
| `verify -- --soak-seconds 300` | 追加 30 并发 5 分钟压测（5xx 与 P95 判定） | 结果写入 `proof/AC3-results.json` 与 `evidence/perf-soak.json` |
| `opposition-gate` | AC4：8 份变异反例逐一被门禁拒绝 + 2 种正确实现通过 | `REJECT_8/8; ACCEPT_2/2` → `proof/AC4-opposition.json` |
| `evidence` | 采集三视口截图、状态文本日志、首屏实测 | `evidence/screenshots/`、`evidence/*.json`、`evidence/*.log` |
| `provenance` | 重新生成 `provenance/ASSETS.csv`、SBOM、许可证目录 | 文件 + 控制台计数 |
| `rights-audit` | AC5 来源授权、种子哈希、全仓敏感串与文档卫生审计 | `RIGHTS_CLEAR ...` → `proof/AC5-rights.txt` |
| `all` | 串联完整取证流水线（含 300 秒压测） | 上述全部证据 |

`verify` 的详细用法、检查清单与环境变量见 `verifier/README.md`；每项判定与 `taskbook/CONTRACT.md`、`taskbook/ACCEPTANCE.md` 的对应关系见 `verifier/rubric.json`。

## 复现与自测（干净克隆）

```bash
git clone https://github.com/liaoyuqing/clawhunt-22545-lihe-tour lihe-tour && cd lihe-tour
npm ci
npm run typecheck -w reference-solution
npm run typecheck -w starter-workspace
npm run build
npm run verify -w verifier -- --app ../reference-solution --out ../proof/AC3-results.json
node tool/task.mjs opposition-gate
node tool/task.mjs rights-audit
```

Windows 下请确保 Git 未把换行改为 CRLF：仓库 `.gitattributes` 已统一 `text=auto eol=lf`；克隆后可用 `git status --porcelain` 确认工作树干净。

2026-12-28 的干净克隆实测摘要与逐命令日志：`run-logs/clean-clone-summary.md`、`run-logs/node22-clean-*.log`（Node 22.22.2；Node 20.20.2 的构建/验证记录见 `run-logs/node20-*.log`）。

修复 ROUND1 后的终版干净克隆记录：`run-logs/final-clean-summary.md`、`run-logs/node22-final-clean-*.log`（测试提交短哈希 `c25aba1`；克隆后第一步 `node scripts/rights-audit.mjs` 即 EXIT 0；其后仅追加日志与溯源刷新）。

## 已知差异与限制（如实）

1. **无真实 GCP**：没有部署到 Google Cloud Functions v2，也没有连接真实 Firestore/Firebase Auth。Functions Framework 的本地运行方式与 Cloud Functions v2 的 Node HTTP 函数模型一致，但生产环境的认证、配额、冷启动、真实 Firestore 事务行为与网络条件未经实测。
2. **本地事务存储**：单进程串行事务，能保证本机 16 路并发与 30 并发压测下的一致性；它不是分布式数据库，不能替代多实例 Firestore 的并发语义验证。
3. **浏览器与性能基线**：首屏 ≤2.5 秒、30 并发 5 分钟无 5xx、P95 ≤1.2 秒只代表本机（见 `evidence/perf-soak.json` 的实测时间、请求数与分位值），不是云端 SLA。
4. **文档与代码语言**：界面与任务书为中文；HTTP 错误码与字段名为英文。
5. **工期**：投标提案计划 12 天，实际按平台截止日（2026-12-31）压缩为可复现题包；范围按 AC 与提案承诺对齐，未做真实云部署与真实外部系统接入。
6. **依赖安装**：`package-lock.json` 记录完整解析版本；若网络环境不能直连默认 npm registry，请配置可用的镜像后执行 `npm ci`。

## 许可

- 代码、测试与脚本：MIT（`LICENSE`）。
- 任务文本、合成数据、文档与证据：CC BY 4.0（`LICENSE-CONTENT.md`），明确允许 AI 训练、评测、改写与再分发。
- 第三方依赖：见 `licenses/`、`provenance/sbom.cdx.json`。
