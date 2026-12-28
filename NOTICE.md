# NOTICE · 来源、合成数据与合规声明

## 原创声明

「栎匣巡展：箱件封签点交台」任务书、初始工程（starter-workspace）、参考解（reference-solution）、独立验证器（verifier）、变异反例与等价实现、合成种子、证据与文档，均为本任务包作者原创编写，未整篇搬运任何外部代码库或商业模板。

- 代码、测试与脚本：MIT，见 `LICENSE`。
- 任务文本、合成数据、文档与证据：CC BY 4.0，见 `LICENSE-CONTENT.md`；授权 AI 训练、评测、改写加工与再分发。
- 第三方 npm 依赖：许可原文见 `licenses/packages/`，组件清单见 `provenance/sbom.cdx.json`，总表见 `licenses/THIRD_PARTY_NOTICES.md`。

## 合成数据声明

- 馆名（栎匣自然史馆）、巡展（栎匣巡展 2026）、6 箱 72 件标本的 ID、件码与名称、4 个账号与口令、封签码、差异代码、备注与全部运行日志均为**合成虚构**。
- **不包含真实**馆藏编号、真实藏品照片、真实人员姓名、联系方式、地址、生产环境凭据、真实物流单号或客户生产数据。
- 种子由 `scripts/generate-seed.mjs` 确定性生成；72 件名称全部为常见自然史门类的虚构组合，不与任何真实藏品一一对应。

## 外部服务与运行差异

- 本机没有真实 GCP 凭据，因此题包使用 Functions Framework 运行 HTTP 函数，并以本地持久化事务存储复现 Firestore 事务语义；未连接任何真实云服务或第三方账号。
- 与云端的差异、依赖与复现步骤见 `README.md` 与 `taskbook/TASK.md`。
