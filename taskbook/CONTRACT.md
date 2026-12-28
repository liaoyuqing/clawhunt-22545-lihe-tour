# 接口契约｜箱件封签点交台 v1

服务端是一个 HTTP 函数（Functions Framework），所有路径前缀 `/api`，JSON UTF-8。浏览器经 SvelteKit 同源路径 `/api/*` 反向代理访问函数服务。

## 1. 认证与通用约定

- 登录返回随机 `token`，后续请求带自定义头 `X-Session: <token>`。无/错 token → 401 `UNAUTHENTICATED`。
- 错误统一形状：`{"error":{"code":"...","message":"..."}}`。
- 角色：`supervisor`、`escort`、`receiver`、`curator`。权限由服务端在每个写接口校验，越权 403 `FORBIDDEN`，不因界面隐藏按钮而放行。
- 所有写命令（POST/PATCH）必须带 `requestId`，格式 `^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$`；缺失/非法 → 400 `REQUEST_ID_REQUIRED`。
- 幂等记录键为 `requestId`（全局唯一，不分接口）：记录首次成功执行的 `{actorId, action, payloadHash, status, body}`。
  - 同 `requestId`、同账号、同操作、同有效载荷：原样返回首次状态码与响应体（含相同 `eventId/at/seq`），不执行、不写审计。即使当前状态已变化仍然重放。
  - 同 `requestId` 但账号/操作/有效载荷不同：409 `IDEMPOTENCY_KEY_REUSED`。
  - 首次执行失败（4xx）不写入幂等记录；同一 `requestId` 修正后重试可成功。
  - 只把契约列出的有效字段计入载荷哈希；忽略的多余字段不参与。
- 时间一律由服务端生成 ISO-8601 UTC 字符串（`at`）；客户端传来的任何时间字段一律忽略。
- 读取接口不写审计；写命令首次被接受时在**同一事务**内写恰好一条审计并保存幂等记录。
- 所有资源 ID 不存在 → 404 `NOT_FOUND`。
- 写命令统一校验顺序：登录 401 → 角色 403 → `requestId` 格式 400 → 事务内查询幂等键（命中：同账号/操作/载荷则原样重放；否则 409 `IDEMPOTENCY_KEY_REUSED`）→ 资源存在性 404 → 请求体字段合法性 400 → 状态/业务前置条件 409 → 提交并写审计。封签业务校验顺序：资源存在 → 封签码格式 400 → 状态 `open` 409 → 12 件核对 409 → 封签码未用 409。

## 2. 数据模型

```ts
type Role = 'supervisor' | 'escort' | 'receiver' | 'curator';
type BoxStatus = 'open' | 'sealed' | 'pending_review' | 'received' | 'returned';
type ItemArrival = 'pending' | 'arrived_ok' | 'discrepancy';
interface ItemCheck { checked: boolean; anomaly: boolean; note: string | null; by: string | null; at: string | null }
interface ItemArrivalState { status: ItemArrival; reasonCode: string | null; note: string | null; by: string | null; at: string | null }
interface Item { id: string; code: string; name: string; check: ItemCheck; arrival: ItemArrivalState }
interface Seal { code: string; by: string; at: string }
interface RevokedSeal { code: string; by: string; at: string; revokedBy: string; revokedAt: string; reason: string }
interface Discrepancy {
  id: string; kind: 'item' | 'seal_mismatch'; itemId: string | null; reasonCode: string;
  note: string | null; flaggedBy: string; flaggedAt: string;
  status: 'open' | 'resolved'; decision: 'return' | 'release' | null;
  resolvedBy: string | null; resolvedAt: string | null; reason: string | null;
}
interface BoxSummary {
  id: string; code: string; title: string; tourId: string; status: BoxStatus;
  sealCode: string | null; note: string | null; itemCount: number;
  counts: { checked: number; anomaly: number; arrivedOk: number; discrepancy: number; pending: number };
}
interface BoxDetail extends BoxSummary { items: Item[]; seal: Seal | null; revokedSeals: RevokedSeal[]; discrepancies: Discrepancy[] }
interface AuditEvent { id: string; boxId: string; seq: number; type: string; actorId: string; actorRole: Role; at: string; requestId: string; data: object }
```

- `counts.checked` = `check.checked` 的件数；`anomaly` = `check.anomaly` 的件数；`arrivedOk` = 到达状态 `arrived_ok` 的件数；`discrepancy` = 到达状态 `discrepancy` 的件数；`pending` = 到达状态 `pending` 的件数。
- 箱状态：`open` 待封 → `sealed` 已封 → (`received` 已签收 | `pending_review` 待复核 → `returned` 退回补正 或 `received` 已签收)；`sealed` 可由主管 `unseal` 回 `open`。`returned` 与 `received` 为终态。
- 差异代码：`MISSING` 缺失、`DAMAGED` 破损、`WRONG_ITEM` 错件、`QTY_DIFF` 数量不符、`SEAL_TORN` 封签破损；另有系统生成的 `SEAL_MISMATCH`（扫码不符，仅 `kind='seal_mismatch'`）。
- 封签码格式：`^[A-Z0-9][A-Z0-9-]{7,31}$`（8–32 位大写字母/数字/连字符，首位为字母或数字），首尾去空白后校验；不自动转大写。

## 3. 种子

- Tour：`{ id: 'tour-lq-2026', name: '栎匣巡展 2026', venue: '栎匣自然史馆' }`。
- 用户：见 `TASK.md` 第 4 节（id 分别为 `sup-01`、`esc-01`、`rec-01`、`cur-01`）。
- 箱：`box-a`…`box-f`，code 为 `A`…`F`；每箱 `items` 12 件，`item-a-01`…`item-a-12`，件码 `LQ-A-01`…；名称由种子脚本给出（72 个不重复的合成标本名）。
- 箱标题：A 甲壳与矿晶；B 羽纹与鸟巢；C 苔藓与蕨叶；D 昆虫与琥珀；E 岩芯与化石；F 种子与果实。

## 4. 接口

### 4.1 公共

| 方法与路径 | 权限 | 说明 |
|---|---|---|
| `POST /api/login` | 公开 | 体 `{username,password}` → 200 `{token,user:{id,name,role}}`；错 401 `INVALID_CREDENTIALS` |
| `POST /api/logout` | 已登录 | 使当前 token 失效 → 200 `{ok:true}` |
| `GET /api/me` | 已登录 | → 200 `{user:{id,name,role}}` |
| `GET /api/health` | 公开 | → 200 `{ok:true,backend:'local-firestore-sim',seeded:true}` |
| `GET /api/tours` | 已登录 | → 200 `{tours:[{id,name,venue}]}` |

### 4.2 读取

`GET /api/boxes?tour=&status=&q=`（已登录，所有角色）

- 返回 `{boxes: BoxSummary[]}`，按 `code` 升序；**摘要不得包含 `items`、`discrepancies`、`revokedSeals` 字段**。
- `tour` 精确匹配 `tourId`（未知值 → 空数组）；`status` 精确匹配箱状态（非法值 → 400 `BAD_REQUEST`）；`q` 对箱 `code/title/note` 做不区分大小写的子串匹配；空参数不筛选。

`GET /api/boxes/:boxId`（已登录）→ 200 `{box: BoxDetail}`。

`GET /api/boxes/:boxId/audit`（已登录）→ 200 `{events: AuditEvent[]}`，按 `seq` 升序。

`GET /api/export.csv?tour=&status=&q=`（仅 `supervisor`）→ 200，`Content-Type: text/csv; charset=utf-8`，`Content-Disposition: attachment; filename="lihe-handover.csv"`。表头：

`tour,boxCode,boxTitle,boxStatus,itemId,itemCode,itemName,checked,anomaly,arrival,reasonCode,sealCode,note`

每个匹配箱的每件一行（未筛选 72 行 + 表头），不随视口/分页变化。`checked/anomaly` 用 `true/false`；`arrival` 为到达状态；`reasonCode`、`sealCode`、`note` 可为空；CSV 按 RFC 4180 加引号转义（含逗号、引号、换行的字段加双引号，内部双引号双写）。

`GET /api/audit/export.csv?tour=`（仅 `supervisor`）→ 200 CSV，表头：

`tour,boxCode,seq,eventId,type,actorId,actorRole,at,requestId,data`

`data` 为该事件 `data` 的 JSON 字符串并按 CSV 规则转义；顺序为箱 `code` 升序，箱内 `seq` 升序；`tour` 给出时仅导出该巡展。

### 4.3 写命令

所有写命令成功均返回 200 与回执 JSON；下表“回执字段”在首次执行与幂等重放时都必须一致。

| 方法与路径 | 角色 | 体 | 前置条件与校验 | 回执字段 |
|---|---|---|---|---|
| `PATCH /api/boxes/:boxId/note` | supervisor、escort | `{note,requestId}` | 箱状态仅 `open` 或 `sealed`（其余 409 `INVALID_STATE`）；`note` 字符串 ≤500 字符（超限 400 `NOTE_TOO_LONG`，`null`/空串视为清空）；审计 `note_updated` | `{ok:true,boxId,note,eventId,at,seq}` |
| `POST /api/boxes/:boxId/check` | escort | `{itemId,checked,anomaly?,note?,requestId}` | 箱须 `open`（否则 409）；`itemId` 须属于该箱（否则 404）；`checked` 布尔（否则 400 `BAD_REQUEST`）；`anomaly` 缺省 false；`checked=false` 时强制 `anomaly=false`；`note` ≤200；写入 `check.by=actor.id, check.at=now`；审计 `item_checked` | `{ok:true,boxId,itemId,check,eventId,at,seq}` |
| `POST /api/boxes/:boxId/seal` | escort | `{sealCode,requestId}`（其余字段忽略） | 箱须 `open`；12 件全部 `check.checked===true` 否则 409 `CHECKLIST_INCOMPLETE`；`sealCode` 合法否则 400 `INVALID_SEAL_CODE`；该码未出现在任何箱的当前封签或 `revokedSeals` 中否则 409 `SEAL_CODE_USED`；通过后状态 → `sealed`，`seal={code,by:actor.id,at:now}`，审计 `seal` | `{ok:true,boxId,status:'sealed',sealCode,eventId,at,seq}` |
| `POST /api/boxes/:boxId/unseal` | supervisor | `{reason,requestId}` | 箱须 `sealed`；`reason` 去空白后非空且 ≤300 字符（否则 400 `REASON_REQUIRED`）；旧签移入 `revokedSeals`（记 `revokedBy/revokedAt/reason`），`seal=null`，状态 → `open`；审计 `unseal` | `{ok:true,boxId,status:'open',sealCode,eventId,at,seq}`（`sealCode` 为被注销的旧码） |
| `POST /api/boxes/:boxId/scan` | receiver | `{scanCode,requestId}` | 箱须 `sealed`（`pending_review`/`received`/`returned`/`open` → 409 `INVALID_STATE`）；`scanCode` 非空字符串否则 400 `BAD_REQUEST`。相等：只写审计 `scan_checked`（`data.match=true`），状态不变；不等：状态 → `pending_review`，创建 `{kind:'seal_mismatch',itemId:null,reasonCode:'SEAL_MISMATCH',note:null,flaggedBy:actor.id,flaggedAt:now,status:'open',decision:null,...}`，审计 `scan_checked`（`data.match=false,data.discrepancyId`） | 相等 `{ok:true,match:true,boxId,status:'sealed',eventId,at,seq}`；不等 `{ok:true,match:false,boxId,status:'pending_review',discrepancyId,eventId,at,seq}` |
| `POST /api/boxes/:boxId/items/:itemId/arrival` | receiver | `{result:'arrived_ok'|'discrepancy',reasonCode?,note?,requestId}` | 箱须 `sealed`（含 `pending_review` 在内其他状态 → 409 `INVALID_STATE`）；`itemId` 须属于该箱；`result` 非法 → 400 `BAD_REQUEST`。`arrived_ok`：设置到达 `{status:'arrived_ok',reasonCode:null,note:null,by,at}`，若 12 件全部 `arrived_ok` 则箱 → `received`；否则保持 `sealed`。`discrepancy`：`reasonCode` 必须属于预置五码之一否则 400 `INVALID_REASON_CODE`；`note` ≤300；设置到达 `{status:'discrepancy',reasonCode,note,by,at}`，箱 → `pending_review`，创建 `{kind:'item',itemId,reasonCode,note,flaggedBy:actor.id,...}`。审计 `arrival_recorded`（`data.result,data.itemId,data.boxStatus,data.discrepancyId?`） | `{ok:true,boxId,itemId,result,boxStatus,discrepancyId?:string|null,eventId,at,seq}` |
| `POST /api/boxes/:boxId/reviews/:discrepancyId` | supervisor | `{decision:'return'|'release',reason,requestId}` | 箱须 `pending_review`；差异须属于该箱且 `status==='open'`（否则 409 `INVALID_STATE`）；`actor.id !== discrepancy.flaggedBy` 否则 403 `SAME_ACCOUNT`；`decision` 非法 → 400 `BAD_REQUEST`；`reason` 去空白后非空且 ≤500（否则 400 `REASON_REQUIRED`）。`return` → 箱 `returned`；`release` → 箱 `received`。差异置 `status='resolved',decision,resolvedBy,resolvedAt,reason`；该箱其余 `open` 差异（若存在）一并按同决定结案。审计 `review_decided` | `{ok:true,boxId,discrepancyId,decision,boxStatus,eventId,at,seq}` |

### 4.4 审计事件 `data` 约定

| type | data |
|---|---|
| `note_updated` | `{note}` |
| `item_checked` | `{itemId,checked,anomaly,note}` |
| `seal` | `{sealCode,fromStatus:'open',toStatus:'sealed'}` |
| `unseal` | `{sealCode,reason,fromStatus:'sealed',toStatus:'open'}` |
| `scan_checked` | `{scanCode,match,boxStatus}`（不等时另含 `discrepancyId`） |
| `arrival_recorded` | `{itemId,result,boxStatus}`（差异时另含 `reasonCode,note,discrepancyId`） |
| `review_decided` | `{discrepancyId,decision,reason,boxStatus}` |

事件字段：`id`（唯一）、`boxId`、`seq`（该箱从 1 递增）、`type`、`actorId`、`actorRole`、`at`、`requestId`、`data`。没有任何修改或删除审计的接口。

## 5. 错误码表

| HTTP | code | 触发 |
|---|---|---|
| 400 | `BAD_REQUEST` | 请求体非法 JSON、缺字段、类型错、非法 status/decision/result |
| 400 | `REQUEST_ID_REQUIRED` | 写命令缺 `requestId` 或格式不符 |
| 400 | `INVALID_SEAL_CODE` | 封签码格式不符 |
| 400 | `INVALID_REASON_CODE` | 差异代码不在预置集合 |
| 400 | `NOTE_TOO_LONG` / `REASON_REQUIRED` | 文本超限 / 理由为空或超限 |
| 401 | `UNAUTHENTICATED` / `INVALID_CREDENTIALS` | 未登录或会话失效 / 登录失败 |
| 403 | `FORBIDDEN` / `SAME_ACCOUNT` | 角色不允许 / 主管与标差异者为同一账号 |
| 404 | `NOT_FOUND` | 箱、件、差异不存在或不属于该箱 |
| 409 | `INVALID_STATE` | 当前状态不允许该操作、已处置、重复封签等 |
| 409 | `CHECKLIST_INCOMPLETE` | 封签时 12 件未全部核对 |
| 409 | `SEAL_CODE_USED` | 封签码已被当前或历史封签使用 |
| 409 | `IDEMPOTENCY_KEY_REUSED` | 同 `requestId` 不同账号/操作/载荷 |

## 6. 旧版（starter）行为基线

`starter-workspace` 保留旧桌面点交簿，并与新契约存在以下**有意缺陷**，属于待解问题，不是契约的一部分：

- `POST /api/login`、`GET /api/boxes`、`PATCH /api/boxes/:boxId/note`、`POST /api/boxes/:boxId/seal`、`GET /api/audit` 可用；`GET /api/boxes` 返回全部 6 箱完整明细（含 72 件）且忽略查询参数。
- `POST /api/boxes/:boxId/seal` 接受 `{sealCode, items, sealedAt}`：不要求 12 件核对、不校验封签码唯一、不校验状态、不校验角色，时间取 `sealedAt`（缺省取主机时钟），每次调用都覆盖并追加一条审计，无幂等。
- 前端导出只把当前屏（前 12 行）拼成 CSV；桌面表格固定最小宽度导致手机横向溢出；没有接收员/押运员专用视图，没有差异与复核。

## 7. 运行环境变量

| 变量 | 作用 | 默认 |
|---|---|---|
| `PORT` | HTTP 函数监听端口 | 8085 |
| `DATA_DIR` | 持久化事务存储目录 | 应用目录下 `.data` |
| `SEED_PATH` | 种子 JSON 路径 | 应用目录下 `seed/seed.json` |
| `FUNCTION_TARGET` | Functions Framework 目标函数名 | `api` |
| `API_BASE_URL` | SvelteKit 代理转发的函数服务基地址 | 回环地址的 8085 端口 |
| `PORT`（Web） | SvelteKit adapter-node 监听端口 | 4173 |

