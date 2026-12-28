#!/usr/bin/env node
// 生成完全合成的种子数据：1 场巡展、4 个合成账号、6 箱 x 12 件 = 72 件。
// 用法：node scripts/generate-seed.mjs [--check]
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

const specimenNames = {
  A: ['琥珀色方解石','玛瑙纹玉髓','海百合灰岩','方铅矿晶簇','萤石八面体','孔雀石切片','黄铁矿立方体','菱锰矿脉','磁铁矿砂','重晶石玫瑰','石英晶洞','石榴石砾'],
  B: ['苍鹭飞羽','翠鸟背羽','猫头鹰绒羽','雁列翼羽','啄木鸟尾羽','织雀巢囊','蜂鸟巢杯','喜鹊巢枝','鸊鷉巢垫','雨燕巢胶','白头鹎羽','雉尾羽'],
  C: ['泥炭藓丛','墙藓垫','白发藓枝','凤尾藓叶','提灯藓伞','羽藓羽片','铁线蕨羽片','肾蕨孢子囊','石韦叶','木贼节茎','卷柏枝','桫椤叶脉'],
  D: ['蓝闪蝶翅','金龟鞘翅','蝉蜕壳','蜻蜓翅膜','螳螂前足','蚁巢琥珀','蜂胶琥珀','树脂包裹蚊','树脂包裹花','螽斯后足','萤火虫甲壳','天牛触角'],
  E: ['三叶虫尾甲','菊石缝合线','腕足贝壳','海百合茎节','珊瑚群体切片','页岩鱼鳞','硅化木年轮','玄武岩岩芯','花岗岩岩芯','片麻岩岩芯','石灰岩岩芯','石膏晶簇'],
  F: ['银杏种核','松籽翅果','枫香果序','橡实壳斗','莲蓬坚果','豆荚种子','蒺藜分果','苍耳果苞','槭树翅果','柏木球果','梧桐蓇葖','樟树浆果核'],
};
const boxTitles = { A: '甲壳与矿晶', B: '羽纹与鸟巢', C: '苔藓与蕨叶', D: '昆虫与琥珀', E: '岩芯与化石', F: '种子与果实' };

export function buildSeed() {
  const boxes = Object.keys(boxTitles).map((letter) => {
    const code = letter.toLowerCase();
    return {
      id: `box-${code}`,
      code: letter,
      title: boxTitles[letter],
      tourId: 'tour-lq-2026',
      items: specimenNames[letter].map((name, index) => ({
        id: `item-${code}-${String(index + 1).padStart(2, '0')}`,
        code: `LQ-${letter}-${String(index + 1).padStart(2, '0')}`,
        name,
      })),
    };
  });
  return {
    version: '1.0.0',
    generatedBy: 'scripts/generate-seed.mjs',
    tour: { id: 'tour-lq-2026', name: '栎匣巡展 2026', venue: '栎匣自然史馆' },
    users: [
      { id: 'sup-01', username: 'sup-01', 'password': 'lihe-sup-2026', name: '岑砚', role: 'supervisor' },
      { id: 'esc-01', username: 'esc-01', 'password': 'lihe-esc-2026', name: '祁岸', role: 'escort' },
      { id: 'rec-01', username: 'rec-01', 'password': 'lihe-rec-2026', name: '舒禾', role: 'receiver' },
      { id: 'cur-01', username: 'cur-01', 'password': 'lihe-cur-2026', name: '明栖', role: 'curator' },
    ],
    reasonCodes: [
      { code: 'MISSING', label: '缺失' },
      { code: 'DAMAGED', label: '破损' },
      { code: 'WRONG_ITEM', label: '错件' },
      { code: 'QTY_DIFF', label: '数量不符' },
      { code: 'SEAL_TORN', label: '封签破损' },
    ],
    boxes,
  };
}

export const seedText = JSON.stringify(buildSeed(), null, 2) + '\n';
export const seedSha256 = createHash('sha256').update(seedText).digest('hex');

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const targets = ['starter-workspace/seed/seed.json', 'reference-solution/seed/seed.json'].map((p) => join(root, p));
  if (process.argv.includes('--check')) {
    let bad = 0;
    for (const target of targets) {
      const current = readFileSync(target, 'utf8');
      if (current !== seedText) { console.error('MISMATCH ' + target); bad += 1; }
    }
    console.log(`SEED_SHA256=${seedSha256}`);
    console.log(bad === 0 ? 'SEED_OK files=2 items=72 boxes=6' : `SEED_MISMATCH count=${bad}`);
    process.exit(bad === 0 ? 0 : 1);
  }
  for (const target of targets) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, seedText, 'utf8');
  }
  console.log(`SEED_SHA256=${seedSha256}`);
  console.log('SEED_WRITTEN files=2 boxes=6 items=72');
}
