/**
 * Quét toàn bộ thư mục con trong Douyin_Offline, đọc caption_original.txt,
 * caption_facebook.txt, notes.txt và tên thư mục để nhận diện ĐỦ tất cả địa điểm
 * (hỗ trợ nhiều địa điểm trong 1 bài, ví dụ: Đà Nẵng, Huế, Hội An) và ghi vào metadata.json.
 *
 * Cách chạy:
 *   node scripts/tag_locations.mjs --dir "D:\anh-douyin\Douyin_Offline"
 */

import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const LocationTagger = require('../lib/locations.js');

function parseArgs() {
  const args = process.argv.slice(2);
  let targetDir = '';
  let dryRun = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--dir' && args[i + 1]) {
      targetDir = args[++i];
    } else if (args[i] === '--dry-run') {
      dryRun = true;
    }
  }
  return { targetDir, dryRun };
}

function readTextSafe(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, 'utf8').trim();
    }
  } catch (_) {}
  return '';
}

function main() {
  const { targetDir, dryRun } = parseArgs();
  if (!targetDir) {
    console.error('Thiếu tham số --dir. Ví dụ: node scripts/tag_locations.mjs --dir "D:\\anh-douyin\\Douyin_Offline"');
    process.exit(1);
  }

  const root = path.resolve(targetDir);
  if (!fs.existsSync(root)) {
    console.error(`Không tìm thấy thư mục: ${root}`);
    process.exit(1);
  }

  const entries = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory());
  let taggedCount = 0;
  let updatedCount = 0;
  let multiCount = 0;
  let untaggedCount = 0;
  const stats = new Map();
  const multiExamples = [];

  for (const entry of entries) {
    const dirPath = path.join(root, entry.name);
    const metaPath = path.join(dirPath, 'metadata.json');

    let meta = {};
    if (fs.existsSync(metaPath)) {
      try {
        meta = JSON.parse(fs.readFileSync(metaPath, 'utf8').replace(/^\uFEFF/, ''));
      } catch (_) {
        meta = {};
      }
    }

    const origText = readTextSafe(path.join(dirPath, 'caption_original.txt'));
    const fbText = readTextSafe(path.join(dirPath, 'caption_facebook.txt'));
    const notesText = readTextSafe(path.join(dirPath, 'notes.txt'));
    const combined = [origText, fbText, notesText, meta.desc || '', entry.name].filter(Boolean).join('\n');

    const existing = LocationTagger.parseProvinces(
      Array.isArray(meta.provinces) && meta.provinces.length > 0 ? meta.provinces : meta.province
    );
    const detected = LocationTagger.detectProvincesFromText(combined);
    const merged = LocationTagger.parseProvinces([...existing, ...detected]);

    if (merged.length > 0) {
      taggedCount++;
      for (const loc of merged) {
        stats.set(loc, (stats.get(loc) || 0) + 1);
      }
      if (merged.length > 1) {
        multiCount++;
        multiExamples.push({ folder: entry.name, locations: merged });
      }
    } else {
      untaggedCount++;
    }

    const joined = merged.join(', ');
    const prevJoined = typeof meta.province === 'string' ? meta.province : '';
    const prevArr = Array.isArray(meta.provinces) ? meta.provinces.join(', ') : '';

    if (joined !== prevJoined || joined !== prevArr) {
      meta.province = joined;
      meta.provinces = merged;
      if (!dryRun && fs.existsSync(metaPath)) {
        fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
      }
      updatedCount++;
    }
  }

  console.log(`=== KẾT QUẢ QUÉT ĐỊA ĐIỂM: ${root} ===`);
  console.log(`Tổng số thư mục: ${entries.length}`);
  console.log(`Đã gắn địa điểm: ${taggedCount} (trong đó ${multiCount} thư mục có >= 2 địa điểm)`);
  console.log(`Chưa có địa điểm trong text: ${untaggedCount}`);
  console.log(`Đã cập nhật metadata.json: ${updatedCount}${dryRun ? ' (dry-run)' : ''}`);
  console.log('\n--- THỐNG KÊ THEO ĐỊA ĐIỂM ---');
  [...stats.entries()]
    .sort((a, b) => b[1] - a[1])
    .forEach(([loc, count]) => console.log(`  📍 ${loc}: ${count} bài`));

  if (multiExamples.length > 0) {
    console.log('\n--- CÁC THƯ MỤC CÓ NHIỀU ĐỊA ĐIỂM ---');
    multiExamples.forEach(item => console.log(`  • ${item.folder} => [${item.locations.join(', ')}]`));
  }
}

main();
