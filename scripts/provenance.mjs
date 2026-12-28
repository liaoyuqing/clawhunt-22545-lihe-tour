#!/usr/bin/env node
// 生成 provenance/ASSETS.csv、provenance/sbom.cdx.json、licenses/ 下依赖许可原文与 NOTICES。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const CREATED_AT = '2026-12-28';
const AUTHOR = 'lihe-tour taskpack authors (original, AI-assisted; synthetic data)';
const SKIP_DIRS = new Set(['node_modules', '.git', '.svelte-kit', 'build', 'dist', '.data', 'tmp', 'zip', '.cache']);
const ASSET_ROOTS = ['taskbook', 'starter-workspace', 'reference-solution', 'verifier', 'scripts', 'tool', 'evidence', 'run-logs', 'licenses'];
const ASSET_FILES = ['README.md', 'LICENSE', 'LICENSE-CONTENT.md', 'NOTICE.md', 'Makefile', 'package.json', 'package-lock.json', '.gitattributes', '.gitignore'];
const SKIP_PATHS = new Set(['verifier/opposition/work']);

function sha256(buf) { return createHash('sha256').update(buf).digest('hex'); }
function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const full = join(dir, entry.name);
    const rel = relative(root, full).split(sep).join('/');
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      if ([...SKIP_PATHS].some((p) => rel === p || rel.startsWith(p + '/'))) continue;
      yield* walk(full);
    } else if (entry.isFile()) { yield { full, rel }; }
  }
}

const kindOf = (rel) => {
  if (rel.startsWith('taskbook/')) return 'task-description';
  if (rel.endsWith('seed.json')) return 'synthetic-seed';
  if (rel.startsWith('evidence/') || rel.startsWith('run-logs/')) return 'evidence-log-or-image';
  if (rel.startsWith('licenses/')) return 'third-party-license-text';
  if (rel.startsWith('verifier/')) return 'verifier-source';
  if (rel.startsWith('starter-workspace/')) return 'starter-source';
  if (rel.startsWith('reference-solution/')) return 'reference-source';
  if (rel.startsWith('scripts/') || rel.startsWith('tool/')) return 'task-tooling';
  if (rel.endsWith('package-lock.json')) return 'dependency-lock';
  return 'project-document-or-config';
};
const licenseOf = (rel) => {
  const kind = kindOf(rel);
  if (kind === 'third-party-license-text') return 'as-listed-in-SBOM';
  if (kind === 'dependency-lock') return 'MIT (generated lockfile; npm metadata)';
  if (['task-description', 'synthetic-seed', 'evidence-log-or-image', 'project-document-or-config'].includes(kind)) return 'CC-BY-4.0 (content)';
  return 'MIT';
};
const sourceOf = (rel) => {
  const kind = kindOf(rel);
  if (kind === 'third-party-license-text') return 'installed npm packages (license files copied verbatim)';
  if (kind === 'dependency-lock') return 'npm install generated';
  if (kind === 'synthetic-seed') return 'scripts/generate-seed.mjs (original synthetic generator)';
  return 'original work authored for this taskpack; no third-party content';
};

// ---------- ASSETS.csv ----------
const assets = [];
const seen = new Set();
for (const name of ASSET_FILES) {
  const full = join(root, name);
  if (existsSync(full) && statSync(full).isFile()) { seen.add(name); assets.push({ rel: name, full }); }
}
for (const d of ASSET_ROOTS) {
  const full = join(root, d);
  if (!existsSync(full)) continue;
  for (const f of walk(full)) { if (!seen.has(f.rel)) { seen.add(f.rel); assets.push(f); } }
}
assets.sort((a, b) => a.rel.localeCompare(b.rel));
const escape = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const rows = [['asset_id', 'path', 'kind', 'author', 'created_at', 'source', 'license', 'ai_training', 'derivative_allowed', 'bytes', 'sha256']];
let n = 0;
for (const { rel, full } of assets) {
  const buf = readFileSync(full);
  n += 1;
  rows.push(['A' + String(n).padStart(4, '0'), rel, kindOf(rel), AUTHOR, CREATED_AT, sourceOf(rel), licenseOf(rel), 'yes', 'yes', buf.length, sha256(buf)]);
}
mkdirSync(join(root, 'provenance'), { recursive: true });
writeFileSync(join(root, 'provenance', 'ASSETS.csv'), rows.map((r) => r.map(escape).join(',')).join('\n') + '\n', 'utf8');
console.log('ASSETS_WRITTEN rows=' + assets.length);

// ---------- SBOM (CycloneDX 1.5 精简) ----------
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
const comps = new Map();
function licenseOfPackage(pkg) {
  const l = pkg.license ?? pkg.licenses;
  if (!l) return null;
  if (typeof l === 'string') return [l];
  if (Array.isArray(l)) return l.map((x) => (typeof x === 'string' ? x : x.type)).filter(Boolean);
  if (typeof l === 'object' && l.type) return [l.type];
  return null;
}
for (const [key, info] of Object.entries(lock.packages || {})) {
  if (!key || !key.includes('node_modules/')) continue;
  const pkgPath = join(root, key, 'package.json');
  if (!existsSync(pkgPath)) continue;
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const name = pkg.name || (info.name ?? key.split('node_modules/').pop());
  const version = pkg.version || info.version;
  if (!name || !version) continue;
  const id = name + '@' + version;
  if (comps.has(id)) continue;
  const licenses = licenseOfPackage(pkg);
  comps.set(id, {
    type: 'library', 'bom-ref': 'npm:' + id, name, version,
    purl: 'pkg:npm/' + name.replace('@', '%40') + '@' + version,
    licenses: (licenses && licenses.length ? licenses : ['UNKNOWN']).map((l) => ({ license: { name: l } })),
  });
}
const direct = new Set();
for (const ws of ['', 'starter-workspace/', 'reference-solution/', 'verifier/']) {
  const p = join(root, ws, 'package.json');
  if (!existsSync(p)) continue;
  const pkg = JSON.parse(readFileSync(p, 'utf8'));
  for (const dep of Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) })) direct.add(dep);
}
const components = [...comps.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
const missingDirect = [...direct].filter((d) => !components.some((c) => c.name === d));
const sbom = {
  bomFormat: 'CycloneDX', specVersion: '1.5', version: 1,
  metadata: {
    timestamp: CREATED_AT + 'T00:00:00Z',
    tools: [{ vendor: 'translations', name: 'lihe-tour provenance generator', version: '1.0.0' }],
    component: { type: 'application', name: 'lihe-tour-taskpack', version: '1.0.0', licenses: [{ license: { id: 'MIT' } }] },
  },
  components,
};
writeFileSync(join(root, 'provenance', 'sbom.cdx.json'), JSON.stringify(sbom, null, 2) + '\n', 'utf8');
console.log('SBOM_WRITTEN components=' + components.length + ' direct=' + direct.size + ' missingDirect=' + missingDirect.join(','));

// ---------- licenses/：复制所有依赖的许可原文 ----------
const licensesDir = join(root, 'licenses');
const packagesDir = join(licensesDir, 'packages');
if (existsSync(packagesDir)) { for (const e of readdirSync(packagesDir)) { const p = join(packagesDir, e); const st = statSync(p); if (st.isDirectory()) { for (const f of readdirSync(p)) { /* leave */ } } } }
mkdirSync(packagesDir, { recursive: true });
const LICENSE_FILE_RE = /^(licen[cs]e|copying|notice)(\.[a-z0-9]+)?$/i;
let copied = 0; let fallback = 0; let dirs = 0;
for (const [key, info] of Object.entries(lock.packages || {})) {
  if (!key || !key.includes('node_modules/')) continue;
  const pkgDir = join(root, key);
  if (!existsSync(pkgDir)) continue;
  const pkgFile = join(pkgDir, 'package.json');
  if (!existsSync(pkgFile)) continue;
  const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'));
  const name = pkg.name || (info.name ?? key.split('node_modules/').pop());
  const version = pkg.version || info.version;
  if (!name || !version) continue;
  const targetDirName = name.replace('/', '__') + '@' + version;
  const targetDir = join(packagesDir, targetDirName);
  mkdirSync(targetDir, { recursive: true }); dirs += 1;
  const files = readdirSync(pkgDir).filter((f) => LICENSE_FILE_RE.test(f) && statSync(join(pkgDir, f)).isFile());
  if (files.length) {
    for (const f of files) { const srcBuf = readFileSync(join(pkgDir, f)); const isText = !srcBuf.includes(0); writeFileSync(join(targetDir, f), isText ? Buffer.from(srcBuf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8') : srcBuf); }
    copied += 1;
  } else {
    const licenses = licenseOfPackage(pkg);
    writeFileSync(join(targetDir, 'NOTICE.txt'), `Package: ${name}@${version}\nDeclared license: ${(licenses ?? ['UNKNOWN']).join(', ')}\nLicense text not shipped in the npm package; see the package repository for full text.\n`, 'utf8');
    fallback += 1;
  }
}
const licenseCount = readdirSync(packagesDir).length;
// NOTICES
const notices = [
  '# 第三方依赖与许可（THIRD-PARTY NOTICES）',
  '',
  '本目录 `licenses/packages/<name>@<version>/` 保存已安装 npm 依赖随包附带的许可原文（逐字复制自 `node_modules`）。找不到随包许可文件的包写入 `NOTICE.txt`，只在 `package.json` 中声明许可。完整组件清单（名称、版本、purl、声明许可）见 `provenance/sbom.cdx.json`。',
  '',
  `- 组件数：${components.length}`,
  `- 包目录数：${licenseCount}`,
  `- 随包许可文件复制的包：${copied}`,
  `- 无随包文本、写入 NOTICE 的包：${fallback}`,
  '',
  '项目自创内容的许可：代码/测试/脚本为 MIT（见 `LICENSE`）；任务书、合成种子、文档与证据为 CC BY 4.0（见 `LICENSE-CONTENT.md`）。',
  '',
  '| 直接依赖 | 声明许可 | 许可文件目录 |',
  '|---|---|---|',
  '| 见 package.json 与 SBOM | 逐包列于 sbom.cdx.json | licenses/packages/ |',
  '',
];
writeFileSync(join(licensesDir, 'THIRD_PARTY_NOTICES.md'), notices.join('\n'), 'utf8');
writeFileSync(join(licensesDir, 'README.md'), [
  '# licenses/ 目录',
  '',
  '- `packages/<name>@<version>/`：该 npm 依赖随包许可原文（`LICENSE*`/`COPYING*`/`NOTICE*`）。',
  '- 每个依赖的声明许可与版本见 `provenance/sbom.cdx.json`。',
  '- 项目自身许可：`LICENSE`（MIT，代码）与 `LICENSE-CONTENT.md`（CC BY 4.0，内容与数据）。',
  '- 本目录由 `scripts/provenance.mjs` 从已安装依赖生成，不修改许可原文内容。',
  '',
].join('\n'), 'utf8');
console.log(`LICENSES_WRITTEN dirs=${licenseCount} copied=${copied} fallback=${fallback}`);
if (missingDirect.length) { console.error('MISSING_DIRECT_DEPS ' + missingDirect.join(',')); process.exit(1); }
