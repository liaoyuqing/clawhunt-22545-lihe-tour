# 等价实现 B：幂等命令文档 + 命令处理器投影（alt-command-ledger）

本目录是 22545「栎匣巡展点交台」题包的第二套服务端实现（正解 B）。它只依据 `taskbook/CONTRACT.md` 的公开契约从零实现，未读取 `reference-solution` 或 `starter-workspace` 的服务端源码；少数契约未写明的边界行为通过启动参考解做黑盒 HTTP 探测来校准（例如 logout 忽略 requestId、错误文案与校验先后）。

## 交付与文件清单

| 路径 | 作用 |
| --- | --- |
| `server/index.ts` | HTTP 入口；导出 `api`（`@google-cloud/functions-framework` 可加载）。认证、角色、路由、读接口、CSV。 |
| `server/ledger.ts` | 命令账本执行器：字段校验后查幂等键、写入命令记录、调用处理器、原子提交；按规范化有效载荷算哈希。 |
| `server/projections.ts` | 七个写命令的 `prepare`（字段校验/归一化）与 `project`（状态/业务校验 + 投影到箱与审计）。 |
| `server/store.ts` | 种子加载、`DATA_DIR/store.jsonl` 单行事务日志、启动重放与 `transact()` 串行写队列。 |
| `server/domain.ts` | 只读 DTO 投影：BoxSummary / BoxDetail / counts。 |
| `server/csv.ts` | RFC 4180 CSV 编码（CRLF）。 |
| `server/auth.ts` | 演示账号校验与进程内随机 token 会话。 |
| `server/types.ts`、`server/errors.ts` | 领域/持久化类型、`ApiError`。 |
| `scripts/build-server.mjs` | esbuild 打包为单个 CJS：`bundle/index.cjs`。 |
| `scripts/start-api.mjs` | 与主应用相同用法的启动器（functions-framework）。 |
| `bundle/index.cjs` | 已构建并提交的产物；根 `.gitignore` 不忽略 `bundle/`。 |
| `seed/seed.json` | 与 `reference-solution/seed/seed.json` 同内容（SHA-256 `88E433A73415EBDB902E4CF94C0714C90A26299A28A426802488C6D3ADCEEC14`）。 |
| `selftest.mjs` | 真实启动服务的黑盒自测（19 组）。 |
| `tsconfig.server.json`、`tsconfig.json`、`package.json`、`.gitignore` | 类型检查、脚本与忽略规则。 |

## 架构：每条写命令先生成幂等命令文档，再投影

写命令不直接改箱状态；它在串行事务中完成「命令文档入账 → 命令处理器投影 → 只增审计」：

1. `server/index.ts` 先认证（`X-Session` 请求头），按端点做角色检查，再校验 `requestId` 格式，随后调用 `transact()` 进入单写者临界区。
2. `server/ledger.ts` 的 `executeBoxCommand`：
   - 资源存在性 404 → 命令的 `prepare()` 做字段校验/归一化（400，失败不写任何账本记录）；
   - 以 action、actor 与规范化有效载荷计算 `payloadHash`，查询命令记录集合 `state.commands[requestId]`。命中且一致 → 原样返回命令记录中的首次回执（不执行投影、不写审计，即使箱状态已变化）；命中但不一致 → 409 `IDEMPOTENCY_KEY_REUSED`；
   - 未命中：构造命令记录（`requestId/actorId/action/payloadHash/status/body`），再运行 `project()` 校验状态/业务前置条件并修改当前箱的草稿（status、seal、revokedSeals、items、discrepancies）；
   - 把命令记录（含首次回执 `body`）、投影后的整箱、审计事件与计数器（`nextEventId`、`nextDiscrepancyId`、`txSeq`）写入**同一个**日志行并 `appendFileSync` 落盘；落盘成功后才替换内存中的投影。
3. `server/projections.ts` 是七个命令处理器（note/check/seal/unseal/scan/arrival/review）。每个处理器分为 `prepare`（幂等查询之前的纯字段校验/归一化）与 `project`（幂等未命中后的状态/业务校验与投影）；审计 `data` 与回执 `body` 在这里生成，回执最终保存在命令记录中，因此首次与重放永远完全一致。
4. `server/store.ts` 的 `transact()` 用 Promise 队列串行化写命令，所有写路径在单个临界区内完成校验、幂等查询、投影与提交。16 路并发不会并发投影；同键并发只有第一个未命中并提交，其余在队列中看到命令记录后返回同一回执。
5. 读接口（列表、详情、审计、导出）只读取投影与日志中的只增事件，不写任何审计。

### 一次提交的日志行

```json
{"n":17,"command":{"requestId":"seal-race-...","actorId":"esc-01","action":"seal","payloadHash":"<sha256>","status":200,"body":{"ok":true,"eventId":"evt-000017","at":"...","seq":17}},"box":{...完整投影...},"event":{"id":"evt-000017","boxId":"box-a","seq":17,"type":"seal","actorId":"esc-01","actorRole":"escort","at":"...","requestId":"...","data":{...}},"nextEventId":18,"nextDiscrepancyId":1}
```

因此命令记录、箱投影与审计在同一事务中原子一致。

### 恢复与幂等重放

- 启动时以种子为基线重放 `store.jsonl`；若崩溃留下不完整尾行，会截断到最后一条完整 JSON 行后再追加。
- 重放命中命令记录后直接返回 `command.body`，所以即使该操作在当前箱状态下会被 409 拒绝，同一 `requestId` 仍返回首次回执且不新增审计。
- 命令键全局唯一；`payloadHash` 包含归一化后的有效载荷与 `boxId`（及 `itemId` / `discrepancyId`，视命令而定）。

参与哈希的有效载荷（归一化后）：

| 命令 | 参与哈希的字段 | 归一化 |
| --- | --- | --- |
| note | `boxId, note` | 缺失 note 视为 `null`；`""` 与 `null` 是不同载荷；不 trim。 |
| check | `boxId, itemId, checked, anomaly, note` | `anomaly` 归一为布尔；`checked=false` 强制 false；缺省 note 为 null。 |
| seal | `boxId, sealCode` | `sealCode` 先 trim，再按格式校验。 |
| unseal | `boxId, reason` | `reason` 先 trim，再校验非空与长度。 |
| scan | `boxId, scanCode` | `scanCode` 先 trim。 |
| arrival | arrived_ok: `boxId, itemId, result`；discrepancy: 再加 `reasonCode, note` | arrived_ok 忽略 reasonCode/note；discrepancy 的 note 原样保留。 |
| review | `boxId, discrepancyId, decision, reason` | `reason` 先 trim。 |

多余字段不进入哈希。

### 业务与数据模型

- 角色：supervisor、escort、receiver、curator；权限矩阵与 `taskbook/CONTRACT.md` 一致。
- 状态机：`open → sealed → pending_review → received | returned`；`sealed` 可被主管 `unseal` 回 `open`。
- 种子：`tour-lq-2026`（栎匣巡展 2026 / 栎匣自然史馆）、4 个演示账号、6 箱（A–F）× 12 件；演示账号与口令见 `seed/seed.json`。
- 审计：事件 id 全局递增 `evt-000001` 起，箱内 `seq` 从 1 递增；只增，不提供修改或删除接口。差异 id 全局递增 `disc-00001` 起。
- 计数：`counts.checked`、`anomaly` 基于核对状态；`arrivedOk/discrepancy/pending` 基于到达状态（`seal_mismatch` 差异不计入 `counts.discrepancy`）。

### HTTP 接口

- 公共：`POST /api/login`、`GET /api/health`。其余均需已登录（缺失/错误 token → 401 `UNAUTHENTICATED`）；未知路由（带有效 token）→ 404 `NOT_FOUND`。
- 读：`GET /api/me`、`/api/tours`、`/api/boxes?tour=&status=&q=`、`/api/boxes/:boxId`、`/api/boxes/:boxId/audit`、`/api/export.csv`（仅 supervisor）、`/api/audit/export.csv`（仅 supervisor）。
- 写：`PATCH /api/boxes/:boxId/note`、`POST /api/boxes/:boxId/check`、`/seal`、`/unseal`、`/scan`、`/items/:itemId/arrival`、`/reviews/:discrepancyId`。
- 全部错误为 `{"error":{"code":"...","message":"..."}}`；时间一律由服务端 `new Date().toISOString()` 生成；客户端时间字段被忽略。
- 审计导出 `data` 列为事件 `data` 的 JSON 字符串；CSV 使用 CRLF，含逗号/引号/换行的字段加引号并把内部引号双写。手递清单 CSV 每个匹配箱每件一行（未筛选 72 数据行 + 表头）。

### 与参考实现的黑盒兼容选择

- `POST /api/logout` 只要求有效会话，不要求 `requestId`（参考解黑盒行为）；其余写命令缺/错 `requestId` 均为 400 `REQUEST_ID_REQUIRED`。
- 校验顺序与参考解一致，例如：角色 403 先于 requestId；资源 404 先于字段 400；字段 400 先于幂等键查询；seal 的码格式 400 先于状态/清单校验；review 的差异 open 检查先于箱状态检查。
- `review` 的 `actor.id !== flaggedBy`（403 `SAME_ACCOUNT`）已实现。受公开角色限制（只有 receiver 可登记差异、只有 supervisor 可复核），正常 API 流程无法让主管同时成为登记人，故黑盒自测无法触发该分支，但分支代码存在。
- 会话 token 仅保存在进程内存（与参考解一致）：重启后旧 token 失效需重新登录；箱状态与命令账本从 `DATA_DIR/store.jsonl` 恢复。

## 启动

依赖由仓库根 `node_modules` 提供，本目录**不需要也不应**单独 `npm install`。

环境变量：

- `PORT`：监听端口，默认 `8085`。
- `DATA_DIR`：事务日志目录，默认 `<本目录>/.data`；相对路径按启动时 cwd 解析（跨目录启动建议绝对路径）。
- `SEED_PATH`：种子路径，默认 `<本目录>/seed/seed.json`；相对路径先按 cwd 查找，找不到再按本目录解析。

从本目录启动（与主应用同用法）：

```sh
cd verifier/opposition/alt-command-ledger
PORT=21600 DATA_DIR="$PWD/.data-demo" node scripts/start-api.mjs
curl http://127.0.0.1:21600/api/health
# {"ok":true,"backend":"local-firestore-sim","seeded":true}
```

从仓库根目录启动（上层工具 / `--api-app` 指向本目录时等价）：

```sh
PORT=21600 \
DATA_DIR="$PWD/verifier/opposition/alt-command-ledger/.data-demo" \
SEED_PATH="$PWD/verifier/opposition/alt-command-ledger/seed/seed.json" \
node verifier/opposition/alt-command-ledger/scripts/start-api.mjs
```

PowerShell（路径使用正斜杠）：

```powershell
$env:PORT='21600'
$env:DATA_DIR="$PWD/verifier/opposition/alt-command-ledger/.data-demo"
node ./verifier/opposition/alt-command-ledger/scripts/start-api.mjs
```

`scripts/start-api.mjs` 从自身目录解析 `bundle/index.cjs` 并向上查找 `@google-cloud/functions-framework` 的 `build/src/main.js`，以 `--target=api --source <bundle> --port <PORT>` 启动。`bundle/index.cjs` 已随仓库提交：干净克隆 + 根 `npm ci` 后无需构建即可直接启动。如果该文件缺失（例如被清理），启动器会先调用 `scripts/build-server.mjs` 自动构建（需要根 `node_modules` 中的 esbuild）；也可以手动执行 `npm run build`。

## 构建与自测

```sh
cd verifier/opposition/alt-command-ledger
npx tsc -p tsconfig.server.json --noEmit   # 类型检查
node scripts/build-server.mjs              # 生成 bundle/index.cjs（npm run build 等价）
node selftest.mjs                          # 黑盒自测；独立随机端口与独立 .tmp DATA_DIR
```

`selftest.mjs` 自行以 `PORT=<随机> DATA_DIR=.tmp/selftest-<pid> SEED_PATH=seed/seed.json node scripts/start-api.mjs` 启动真实服务，所有断言通过 `fetch` 完成，结束后清理临时数据目录。覆盖 19 组：

- 健康检查、401/403/404 与登录、logout、me、tours；
- 箱列表摘要/筛选（tour/status/q）、详情、空审计、404；
- note 字段校验、同键同载荷重放（键重排 + 多余字段）回执完全一致且审计不增、同键异载荷/异账号/异操作/异箱 409、首次失败 4xx 不记账；
- check 字段校验、12 件核对、counts 与审计 data；
- seal 的格式 400 → 状态/清单 409 顺序、清单不全 409、合法封签；
- **16 路并发不同 requestId 封签**：恰好 1 个 200、15 个 409，只有 1 条 seal 审计；
- **16 路并发同 requestId 扫描**：全部 200 且回执逐字段相同，审计只增 1 条；
- 封签后 check 409、扫码相符（含 trim）与不符进入 pending_review；
- unseal 校验、旧签进入 revokedSeals、旧码在启封后及跨箱重封均 409 `SEAL_CODE_USED`、重封；
- 第 11 件到达后仍 sealed、第 12 件后 received；
- 单件差异冻结与箱间隔离（D 冻结期间 C 可完整核对、封签、收货）；
- 主管复核 release（B 的 seal_mismatch）与 return（D 的单件差异），差异结案字段与回执；
- 审计只增、箱内 seq 连续、全局 evt id 覆盖、`audit/export.csv` 每行与箱审计一致且 data 可 JSON.parse；
- `export.csv` 72 数据行、13 列、RFC 4180 转义（含逗号/引号/换行的箱 note）、CRLF、筛选与 Content-Disposition；
- 持久化：`store.jsonl` 每行含命令文档+箱+事件；重启后恢复状态、旧 token 失效、已锁箱上的旧命令重放仍返回首次回执、异载荷 409。

## 交叉验证记录

2026-12-28 题包 verifier 对 `--api-app verifier/opposition/alt-command-ledger` 完整运行（参考解前端 + 本目录 API）：**52/52 项检查通过、rubric 58/58 全 yes、退出码 0**；同一轮 AC4 门禁汇总为 `REJECT_8/8; ACCEPT_2/2`。仓库生成物记录在 `proof/alt-command-ledger-results.json` 与 `proof/AC4-opposition.json`（不在本目录内，未由实现者修改）。

## 设计边界

- 本地单进程文件存储：写命令全局串行、追加单行日志后切换内存投影；不做跨进程文件锁，不面向多实例部署。
- `appendFileSync` 作为本地原子提交点（单行日志）；没有额外的 fsync，崩溃时按不完整尾行截断恢复。
- 会话仅进程内存；服务重启后需重新登录，但 `DATA_DIR` 中的箱投影与命令账本保留。
- 种子账号与口令仅用于本地题包演示。

