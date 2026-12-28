#!/usr/bin/env node
// AC5：来源与授权审计 → proof/AC5-rights.txt（输出 RIGHTS_CLEAR）
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const proofDir = join(root, 'proof'); mkdirSync(proofDir, { recursive: true });
const lines = []; const problems = [];
function check(name, ok, detail = '') { lines.push((ok ? 'OK   ' : 'FAIL ') + name + (detail ? ' :: ' + detail : '')); if (!ok) problems.push(name + (detail ? ' :: ' + detail : '')); }
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const exists = (rel) => existsSync(join(root, rel));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// 1. 自创内容许可文件
check('LICENSE (MIT code)', exists('LICENSE') && read('LICENSE').includes('MIT License'));
check('LICENSE-CONTENT.md (CC BY 4.0 content)', exists('LICENSE-CONTENT.md') && read('LICENSE-CONTENT.md').includes('Attribution 4.0') && read('LICENSE-CONTENT.md').toLowerCase().includes('artificial intelligence'));
check('NOTICE.md (合成数据声明)', exists('NOTICE.md') && read('NOTICE.md').includes('合成') && read('NOTICE.md').includes('不包含真实'));

// 2. 种子：72 件、唯一、与生成器一致
const seedPath = join(root, 'reference-solution', 'seed', 'seed.json');
const seedBuf = readFileSync(seedPath);
const seedSha = sha256(seedBuf);
const seed = JSON.parse(seedBuf.toString('utf8'));
const items = seed.boxes.flatMap((b) => b.items);
const ids = new Set(items.map((i) => i.id)); const codes = new Set(items.map((i) => i.code)); const names = new Set(items.map((i) => i.name));
check('种子 6 箱 x 12 件 = 72', seed.boxes.length === 6 && seed.boxes.every((b) => b.items.length === 12) && items.length === 72);
check('种子 ID/件码/名称唯一', ids.size === 72 && codes.size === 72 && names.size === 72, `ids=${ids.size} codes=${codes.size} names=${names.size}`);
check('种子仅 4 个合成账号 + 5 个差异代码', seed.users.length === 4 && seed.reasonCodes.length === 5);
const seedSecret = new RegExp(['c','ph','_'].join('') + '|' + ['gh','p','_'].join('') + '|' + ['gh','o','_'].join(''));
check('种子不含外部 URL/真实凭据模式', !/https?:\/\//.test(seedBuf.toString('utf8')) && !seedSecret.test(seedBuf.toString('utf8')));
check('starter/reference 种子逐字节一致', read('starter-workspace/seed/seed.json') === read('reference-solution/seed/seed.json'));
const gen = await import('../scripts/generate-seed.mjs?t=' + Date.now()).catch(() => null);
check('种子可由生成器复现（同哈希）', !!gen && gen.seedSha256 === seedSha, 'sha256=' + seedSha);

// 3. ASSETS.csv 覆盖与哈希
function parseCsv(text) {
  const rows = []; let row = []; let cur = ''; let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) { if (c === '"' && text[i + 1] === '"') { cur += '"'; i += 1; } else if (c === '"') inQ = false; else cur += c; }
    else if (c === '"') inQ = true; else if (c === ',') { row.push(cur); cur = ''; } else if (c === '\n') { row.push(cur); cur = ''; rows.push(row); row = []; } else if (c !== '\r') cur += c;
  }
  if (cur.length || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.length > 1 || r[0] !== '');
}
let assetRows = [];
if (exists('provenance/ASSETS.csv')) { try { assetRows = parseCsv(read('provenance/ASSETS.csv')).slice(1); } catch { assetRows = []; } }
let badHash = 0; let missingAsset = 0; let nodeModuleRows = 0;
for (const r of assetRows) { const p = r[1]; const h = r[10]; if (!p || p.includes('node_modules/')) { nodeModuleRows += 1; continue; } const full = join(root, p); if (!existsSync(full)) { missingAsset += 1; continue; } if (sha256(readFileSync(full)) !== h) badHash += 1; }
check('ASSETS.csv 记录自创资产 >= 60', assetRows.length >= 60, 'rows=' + assetRows.length);
check('ASSETS.csv 每条哈希与文件一致', badHash === 0 && missingAsset === 0 && nodeModuleRows === 0, `rows=${assetRows.length} badHash=${badHash} missing=${missingAsset} nodeModulesRows=${nodeModuleRows}`);
const seedRows = assetRows.filter((r) => r[1] === 'reference-solution/seed/seed.json');
check('ASSETS.csv 种子哈希对应生成器', seedRows.length === 1 && seedRows[0][10] === seedSha);
const assetHeader = exists('provenance/ASSETS.csv') ? read('provenance/ASSETS.csv').split(/\r?\n/)[0] : '';
check('ASSETS.csv 字段含作者/日期/来源/许可/ai_training/derivative_allowed', ['author', 'created_at', 'source', 'license', 'ai_training', 'derivative_allowed', 'sha256'].every((c) => assetHeader.split(',').includes(c)));

// 4. SBOM 与许可原文
let sbom = null;
try { sbom = JSON.parse(read('provenance/sbom.cdx.json')); } catch { sbom = null; }
const compCount = sbom?.components?.length ?? 0;
check('SBOM CycloneDX 组件 >= 150', !!sbom && sbom.bomFormat === 'CycloneDX' && compCount >= 150, 'components=' + compCount);
const direct = new Set();
for (const ws of ['', 'starter-workspace/', 'reference-solution/', 'verifier/']) { const p = join(root, ws, 'package.json'); if (!existsSync(p)) continue; const pkg = JSON.parse(readFileSync(p, 'utf8')); for (const d of Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) })) direct.add(d); }
const sbomNames = new Set((sbom?.components ?? []).map((c) => c.name));
const missingDirect = [...direct].filter((d) => !sbomNames.has(d));
check('SBOM 覆盖全部直接依赖', missingDirect.length === 0, 'direct=' + direct.size + ' missing=' + missingDirect.join(','));
const hasValidLicense = (sbom?.components ?? []).every((c) => Array.isArray(c.licenses) && c.licenses.length > 0);
check('SBOM 每组件都有声明许可字段', hasValidLicense);
const licDir = join(root, 'licenses', 'packages');
const licDirs = existsSync(licDir) ? readdirSync(licDir).filter((d) => statSync(join(licDir, d)).isDirectory()).length : 0;
check('licenses/packages 许可目录 >= 100', licDirs >= 100, 'dirs=' + licDirs);
check('licenses README 与 THIRD_PARTY_NOTICES', exists('licenses/README.md') && exists('licenses/THIRD_PARTY_NOTICES.md'));

// 5. 全仓敏感串扫描（排除第三方许可原文、构建产物、node_modules）
const SKIP_DIRS = new Set(['node_modules', '.git', '.svelte-kit', 'build', 'dist', '.data', 'tmp', 'packages']);
const BIN_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.woff', '.woff2', '.zip', '.pdf', '.jar']);
function* walk(dir) { for (const e of readdirSync(dir, { withFileTypes: true })) { const full = join(dir, e.name); const rel = relative(root, full).split(sep).join('/'); if (e.isDirectory()) { if (SKIP_DIRS.has(e.name)) continue; if (rel === 'licenses/packages') continue; if (rel === 'provenance') continue; yield* walk(full); } else if (e.isFile() && !BIN_EXT.has(extname(e.name).toLowerCase())) yield { full, rel }; } }
const allFiles = [...walk(root)];
const joinParts = (parts) => new RegExp(parts.join(''));
// 用片段拼出敏感模式，避免审计脚本自身出现被扫描的字面量。
const SECRET_PATTERNS = [
  joinParts(['c','ph','_']), joinParts(['gh','o','_']), joinParts(['gh','p','_']), joinParts(['github','_pat','_']),
  /AKIA[0-9A-Z]{16}/, joinParts(['Authorization',':\\s*','Bearer']), /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
let secretHits = [];
for (const f of allFiles.filter((x) => !x.rel.startsWith('licenses/') && !x.rel.startsWith('provenance/'))) {
  let s = ''; try { s = readFileSync(f.full, 'utf8'); } catch { continue; }
  for (const p of SECRET_PATTERNS) if (p.test(s)) secretHits.push(f.rel + ' :: ' + String(p));
}
check('全仓无平台密钥/令牌/敏感授权头/私钥/云凭据模式', secretHits.length === 0, secretHits.slice(0, 5).join(' | '));

// 6. 文档卫生（禁止回环地址/裸 IP/40 位 sha/未完成词）
const docFiles = allFiles.filter((x) => x.rel === 'README.md' || x.rel === 'NOTICE.md' || x.rel === 'LICENSE-CONTENT.md' || x.rel === 'LICENSES.md' || x.rel.startsWith('taskbook/') || /^verifier\/(README|review-independence)\.md$/.test(x.rel) || /^starter-workspace\/(README|TASK)\.md$/.test(x.rel) || /^reference-solution\/(README|TASK)\.md$/.test(x.rel) || /^evidence\/.*\.(md|txt|log|json)$/.test(x.rel));
const HYGIENE = [/raw\.githubusercontent\.com/i, /localhost/i, /127\.0\.0\.1/, /\b\d{1,3}(?:\.\d{1,3}){3}\b/, /\b[0-9a-fA-F]{40}\b/, /placeholder/i, /\bTODO\b/, /\bxxx\b/i, /占位/];
let hygieneHits = [];
for (const f of docFiles) {
  let s = ''; try { s = readFileSync(f.full, 'utf8'); } catch { continue; }
  for (const p of HYGIENE) { const m = s.match(p); if (m) hygieneHits.push(f.rel + ' :: ' + m[0]); }
}
check('文档/证据卫生：无回环地址、裸 IP、40 位 sha、未完成词', hygieneHits.length === 0, [...new Set(hygieneHits)].slice(0, 10).join(' | '));

// 7. 关键证据文件齐套且为正结果
const required = ['proof/AC1-parts.txt', 'proof/AC2-coldup.log', 'proof/AC2-smoke-legacy.log', 'proof/AC3-results.json', 'proof/AC3-review.txt', 'proof/AC4-opposition.json'];
for (const f of required) check('证据存在 ' + f, exists(f) && statSync(join(root, f)).size > 20);
if (exists('proof/AC1-parts.txt')) check('AC1 PARTS_OK', read('proof/AC1-parts.txt').includes('PARTS_OK'));
if (exists('proof/AC2-coldup.log')) check('AC2 COLDUP_OK', read('proof/AC2-coldup.log').includes('COLDUP_OK'));
if (exists('proof/AC2-smoke-legacy.log')) check('AC2 SMOKE_LEGACY_OK', read('proof/AC2-smoke-legacy.log').includes('SMOKE_LEGACY_OK'));
let ac3 = null; try { ac3 = JSON.parse(read('proof/AC3-results.json')); } catch { ac3 = null; }
check('AC3 结果全部通过且 rubric 全为是', !!ac3 && ac3.summary && ac3.summary.failed === 0 && ac3.summary.total > 0 && ac3.rubric && ac3.rubric.allYes === true, ac3 ? `passed=${ac3.summary.passed}/${ac3.summary.total} rubric=${ac3.rubric.passed}/${ac3.rubric.total}` : '');
let ac4 = null; try { ac4 = JSON.parse(read('proof/AC4-opposition.json')); } catch { ac4 = null; }
const ac4Text = exists('proof/AC4-opposition.json') ? read('proof/AC4-opposition.json') : '';
check('AC4 8 反例全拒 + 2 正解全过', ac4Text.includes('REJECT_8/8') && ac4Text.includes('ACCEPT_2/2'));
const shots = existsSync(join(root, 'evidence', 'screenshots')) ? readdirSync(join(root, 'evidence', 'screenshots')).filter((f) => f.endsWith('.png')).length : 0;
check('evidence 截图 >= 3 张', shots >= 3, 'png=' + shots);
const runLogs = existsSync(join(root, 'run-logs')) ? readdirSync(join(root, 'run-logs')).filter((f) => f.endsWith('.log')) : [];
check('run-logs 干净克隆实测日志存在', runLogs.length >= 1, runLogs.join(','));

const summary = problems.length === 0
  ? `RIGHTS_CLEAR assets=${assetRows.length} sbom=${compCount} license_dirs=${licDirs} seed_sha256=${seedSha} secret_hits=0 hygiene_hits=0 proofs=${required.length}`
  : `RIGHTS_FAIL count=${problems.length}`;
lines.push('', summary);
writeFileSync(join(proofDir, 'AC5-rights.txt'), lines.join('\n') + '\n', 'utf8');
console.log(summary);
if (problems.length) { console.error('FAILED: ' + problems.join(' | ')); process.exit(1); }
