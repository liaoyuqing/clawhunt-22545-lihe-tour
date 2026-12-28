# 终版干净克隆实测摘要（复核整改后，2026-12-28）

- 克隆来源：本地仓库提交 `4726278`（完整哈希见交付工作记录；克隆目录 `clean2/` 不在仓库内）；克隆后 `git status --porcelain` 为 0 行。
- 运行环境：Windows，Node.js v22.22.2，npm 11.12.1，GNU make 可用；Node 20.20.2 的构建/验证历史日志见 `run-logs/node20-*.log`。
- 脱敏说明：日志副本仅把函数/Web 的回环地址写成 `<loopback>` 并保留端口，把 24 位以上的十六进制摘要保留前 16 位并加 `-prefix`；命令、输出、统计、退出码未改。
- 复跑顺序提醒：`verify`/`evidence`/`opposition` 会重新生成 `proof/`、`evidence/` 下被 `provenance/ASSETS.csv` 收录的文件，之后须先运行 `node scripts/provenance.mjs`，再运行 `rights-audit`；否则 ASSETS 哈希会过期（本克隆首次右审因此失败，按序重跑后通过）。

| 命令 | 退出码 | 关键实测 | 日志 |
|---|---:|---|---|
| `npm ci --no-audit --no-fund` | 0 | added 204 packages | `run-logs/node22-final-clean-npm-ci.log` |
| `npm run typecheck -w reference-solution` | 0 | svelte-check 0 errors（19 warnings） | `run-logs/node22-final-clean-typecheck-gold.log` |
| `npm run typecheck -w starter-workspace` | 0 | svelte-check 0 errors（7 warnings） | `run-logs/node22-final-clean-typecheck-starter.log` |
| `npm run build` | 0 | 两应用函数 bundle + SvelteKit adapter-node 构建成功 | `run-logs/node22-final-clean-build.log` |
| `node tool/task.mjs coldup` | 0 | 两次冷启摘要相同、种子哈希相同、备注跨重启保留；`COLDUP_OK` | `run-logs/node22-final-clean-coldup.log` |
| `node tool/task.mjs smoke-legacy` | 0 | 旧版 72 行整表、导出 12 行、备注持久、390 宽 scrollWidth=1240 溢出；`SMOKE_LEGACY_OK` | `run-logs/node22-final-clean-smoke-legacy.log` |
| `npm run verify -w verifier -- --app ../reference-solution --out ../proof/AC3-results.json` | 0 | `SUMMARY mode=full total=52 passed=52 failed=0 exit=0 rubric=58/58 allYes=true` | `run-logs/node22-final-clean-verify-gold.log` |
| `npm run verify -w verifier -- --app ../starter-workspace --out ../proof/starter-verifier.json` | 1（预期） | `passed=3 failed=49 rubric=3/58 allYes=false`，旧版缺陷被区分 | `run-logs/node22-final-clean-verify-starter.log` |
| `node tool/task.mjs evidence` | 0 | 9 张截图、7 条状态日志、`EVIDENCE_OK` | `run-logs/node22-final-clean-evidence.log` |
| `node verifier/opposition/run-opposition.mjs` | 0 | `REJECT_8/8; ACCEPT_2/2`，A/B 各 52/52 | `run-logs/node22-final-clean-opposition.log` |
| `node scripts/provenance.mjs` | 0 | `ASSETS_WRITTEN rows=328`、SBOM 202 组件、licenses 202 目录 | `run-logs/node22-final-clean-provenance.log` |
| `node scripts/rights-audit.mjs` | 0 | `RIGHTS_CLEAR assets=328 sbom=202 license_dirs=202 seed_sha256=88e433a7… secret_hits=0 hygiene_hits=0 proofs=6` | `run-logs/node22-final-clean-rights-audit.log` |
| `node scripts/part-audit.mjs` | 0 | `PARTS_OK taskbook=4 starter=yes reference=yes verifier=yes rubric=58 provenance=yes screenshots=9` | `run-logs/node22-final-clean-part-audit.log` |

300 秒 30 并发压测在仓库版参考解上执行（`proof/AC3-results.json`、`evidence/perf-soak.json`）：53/53 通过、rubric 58/58、23,443 请求全部 200、0 个 5xx、P50 342.9ms、P95 664.3ms、P99 1126.5ms、最大 3363ms；与等价实现验证同机并发，数值为保守实测。
