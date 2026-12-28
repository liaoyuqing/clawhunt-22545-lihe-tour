# 终版干净克隆实测摘要（ROUND1 修复后，2026-12-28）

- 克隆来源：本地仓库提交 `c25aba1`（克隆后 `git status --porcelain` 为 0 行；`git ls-files --eol` 中 `w/crlf`/`w/mixed` 为 0，全部文本为 LF）。克隆目录 `clean3/` 不在仓库内。
- 运行环境：Windows，Node.js v22.22.2，npm 11.12.1，GNU make 可用；Node 20.20.2 的构建/验证历史日志见 `run-logs/node20-*.log`。
- **第一步验证**：全新克隆后不安装依赖、不运行其他工具，直接执行 `node scripts/rights-audit.mjs` → EXIT 0，输出 `RIGHTS_CLEAR assets=342 sbom=202 license_dirs=202 seed_sha256=88e433a7… secret_hits=0 hygiene_hits=0 proofs=6`；同一结果的完整日志见下表 `run-logs/node22-final-clean-rights-audit.log`。
- 根因与修复：此前 `provenance/ASSETS.csv` 中 3 个依赖许可文件与 23 个 run-logs 的 bytes/sha256 是在 CRLF 工作区上计算的，而仓库索引/克隆为 LF。已把全仓文本统一为 LF，并修改 `scripts/provenance.mjs` 在复制依赖许可原文时写 LF，再重算 ASSETS；本次日志均以 LF 写入，回环地址仅替换为 `<loopback>`（保留端口），SHA-256 不截断。
- 复跑顺序：`verify`/`evidence`/`opposition` 会重写被 ASSETS 收录的 proof/evidence 文件，之后须先 `node scripts/provenance.mjs` 再 `node scripts/rights-audit.mjs`。

| 命令 | 退出码 | 关键实测 | 日志 |
|---|---:|---|---|
| `node scripts/rights-audit.mjs`（克隆后第一步） | 0 | `RIGHTS_CLEAR assets=342 … secret_hits=0 hygiene_hits=0` | 本摘要（同时见 `run-logs/node22-final-clean-rights-audit.log`） |
| `npm ci --no-audit --no-fund` | 0 | added 204 packages | `run-logs/node22-final-clean-npm-ci.log` |
| `npm run typecheck -w reference-solution` | 0 | svelte-check 0 errors（19 warnings） | `run-logs/node22-final-clean-typecheck-gold.log` |
| `npm run typecheck -w starter-workspace` | 0 | svelte-check 0 errors（7 warnings） | `run-logs/node22-final-clean-typecheck-starter.log` |
| `npm run build` | 0 | 两应用函数 bundle + SvelteKit adapter-node 构建成功 | `run-logs/node22-final-clean-build.log` |
| `node tool/task.mjs coldup` | 0 | 两次冷启摘要相同、种子哈希相同、备注跨重启保留；`COLDUP_OK` | `run-logs/node22-final-clean-coldup.log` |
| `node tool/task.mjs smoke-legacy` | 0 | 旧版 72 行整表、导出 12 行、备注持久、390 宽 scrollWidth=1240 溢出；`SMOKE_LEGACY_OK` | `run-logs/node22-final-clean-smoke-legacy.log` |
| `npm run verify -w verifier -- --app ../reference-solution --out ../proof/AC3-results.json` | 0 | `total=52 passed=52 failed=0 rubric=58/58 allYes=true`（标准运行，未含 300 秒压测） | `run-logs/node22-final-clean-verify-gold.log` |
| `npm run verify -w verifier -- --app ../starter-workspace --out ../proof/starter-verifier.json` | 1（预期） | `total=52 passed=3 failed=49 rubric=3/58 allYes=false` | `run-logs/node22-final-clean-verify-starter.log` |
| `node tool/task.mjs evidence` | 0 | 9 张截图、7 条状态日志；`EVIDENCE_OK` | `run-logs/node22-final-clean-evidence.log` |
| `node verifier/opposition/run-opposition.mjs` | 0 | `REJECT_8/8; ACCEPT_2/2`；正解 A/B 各 52/52 | `run-logs/node22-final-clean-opposition.log` |
| `node scripts/provenance.mjs` | 0 | `ASSETS_WRITTEN rows=342`、SBOM 202 组件、licenses 202 目录 | `run-logs/node22-final-clean-provenance.log` |
| `node scripts/rights-audit.mjs` | 0 | `RIGHTS_CLEAR assets=342 sbom=202 license_dirs=202 seed_sha256=88e433a7… secret_hits=0 hygiene_hits=0 proofs=6` | `run-logs/node22-final-clean-rights-audit.log` |
| `node scripts/part-audit.mjs` | 0 | `PARTS_OK taskbook=4 starter=yes reference=yes verifier=yes rubric=58 provenance=yes screenshots=9` | `run-logs/node22-final-clean-part-audit.log` |

仓库内参考解另有一次含 300 秒压测的完整运行（`proof/AC3-results.json`、`evidence/perf-soak.json`）：53/53、rubric 58/58、R58 覆盖 53 项（含 `P02-soak`）；23,443 请求全部 200、0 个 5xx、P50 342.9ms、P95 664.3ms、P99 1126.5ms、最大 3363ms；首屏 1,979ms。该轮与等价实现验证同机并发，数值为保守实测。
