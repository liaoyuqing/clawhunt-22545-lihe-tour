# 干净克隆实测摘要（2026-12-28）

- 克隆来源：本地仓库（最终提交短哈希 `47a9c57`），克隆目录 `clean/`（不在仓库内）。
- 运行环境：Windows，Node.js v22.22.2，npm 11.12.1，GNU make 可用。Node.js v20.20.2 的构建与验证记录另见 `run-logs/node20-*.log`。
- 克隆后 `git status --porcelain` 行数：0。
- 说明：为保持公开仓库整洁，下列日志副本仅做了两处等价脱敏：函数/Web 服务回环 URL 的地址写成 `<loopback>` 并保留端口；64 位 SHA-256 值保留前 16 位并加 `-prefix`。命令、输出、统计与退出码未改动。

| 命令 | 退出码 | 关键实测 | 日志 |
|---|---:|---|---|
| `npm ci --no-audit --no-fund` | 0 | added 204 packages（约 21 秒） | `run-logs/node22-clean-npm-ci.log` |
| `npm run typecheck -w reference-solution` | 0 | svelte-check 0 errors（19 warnings） | `run-logs/node22-clean-typecheck-gold.log` |
| `npm run typecheck -w starter-workspace` | 0 | svelte-check 0 errors（7 warnings） | `run-logs/node22-clean-typecheck-starter.log` |
| `npm run build` | 0 | gold 与 starter 的 server 产物 + SvelteKit adapter-node 构建成功 | `run-logs/node22-clean-build.log` |
| `node tool/task.mjs coldup` | 0 | 两次冷启摘要相同，种子哈希相同，重启后备注保留；`COLDUP_OK` | `run-logs/node22-clean-coldup.log` |
| `node tool/task.mjs smoke-legacy` | 0 | 旧版 72 行整表、导出 12 行、393 宽时 scrollWidth=1240 溢出；`SMOKE_LEGACY_OK` | `run-logs/node22-clean-smoke-legacy.log` |
| `npm run verify -w verifier -- --app ../reference-solution --out ../proof/AC3-results.json` | 0 | 52/52 通过，rubric 58/58 allYes=true（未含 300 秒压测） | `run-logs/node22-clean-verify-gold.log` |
| `node tool/task.mjs evidence` | 0 | 9 张截图、7 条状态日志；`EVIDENCE_OK` | `run-logs/node22-clean-evidence.log` |
| `node verifier/opposition/run-opposition.mjs` | 0 | `REJECT_8/8; ACCEPT_2/2`；正解 A/B 各 52/52 | `run-logs/node22-clean-opposition.log` |

300 秒 30 并发压测记录见 `evidence/perf-soak.json` 与 `proof/AC3-results.json`（53/53，含 P02）；其运行时代码与上述干净克隆使用同一提交的参考解与验证器。
