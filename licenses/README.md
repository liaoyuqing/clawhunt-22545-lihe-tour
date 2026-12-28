# licenses/ 目录

- `packages/<name>@<version>/`：该 npm 依赖随包许可原文（`LICENSE*`/`COPYING*`/`NOTICE*`）。
- 每个依赖的声明许可与版本见 `provenance/sbom.cdx.json`。
- 项目自身许可：`LICENSE`（MIT，代码）与 `LICENSE-CONTENT.md`（CC BY 4.0，内容与数据）。
- 本目录由 `scripts/provenance.mjs` 从已安装依赖生成，不修改许可原文内容。
