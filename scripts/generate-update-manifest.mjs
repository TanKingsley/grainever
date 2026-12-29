#!/usr/bin/env node
// 根据 Tauri updater 产物（.sig 文件）生成 latest.json
// 用法：node scripts/generate-update-manifest.mjs <artifactsDir> <version> <baseUrl>
import fs from 'node:fs';
import path from 'node:path';

const [dir = 'dist', rawVersion = '', baseUrl = ''] = process.argv.slice(2);
if (!rawVersion || !baseUrl) {
  console.error('用法：node scripts/generate-update-manifest.mjs <artifactsDir> <version> <baseUrl>');
  process.exit(1);
}
const base = baseUrl.replace(/\/+$/, '');
const version = rawVersion.replace(/^v/, '');

function walk(d) {
  if (!fs.existsSync(d)) return [];
  const out = [];
  for (const name of fs.readdirSync(d)) {
    const p = path.join(d, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const files = walk(dir);
const sigFiles = files.filter((f) => f.endsWith('.sig'));
if (!sigFiles.length) {
  console.log('没有发现 .sig 更新产物，跳过 latest.json 生成');
  process.exit(0);
}

const platforms = {};
for (const sigFile of sigFiles) {
  const signature = fs.readFileSync(sigFile, 'utf8').trim();
  const artifact = sigFile.slice(0, -4);
  const name = path.basename(artifact);
  const lower = name.toLowerCase();
  let key = '';
  if (lower.endsWith('.app.tar.gz') || lower.endsWith('.dmg.tar.gz')) {
    key = /x86_64|x64|intel/i.test(name) ? 'darwin-x86_64' : 'darwin-aarch64';
  } else if (lower.endsWith('.exe.zip') || lower.endsWith('.nsis.zip') || lower.endsWith('.exe') || lower.endsWith('.msi')) {
    key = 'windows-x86_64';
  } else if (lower.endsWith('.appimage') || lower.endsWith('.appimage.tar.gz')) {
    key = 'linux-x86_64';
  }
  if (!key) continue;
  platforms[key] = {
    signature,
    url: `${base}/${encodeURIComponent(name)}`,
  };
}

if (!Object.keys(platforms).length) {
  console.log('未识别到可用的 updater 平台产物，跳过 latest.json 生成');
  process.exit(0);
}

const manifest = {
  version,
  notes: process.env.UPDATE_NOTES || '',
  pub_date: new Date().toISOString(),
  platforms,
};
const out = path.join(dir, 'latest.json');
fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
console.log('已生成', out, Object.keys(platforms));
