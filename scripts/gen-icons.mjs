import sharp from 'sharp';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const svgPath = path.join(root, 'public', 'icon.svg');
const svg = fs.readFileSync(svgPath);

const androidDir = path.join(root, 'android', 'app', 'src', 'main', 'res');
const densities = {
  'mdpi': 48,
  'hdpi': 72,
  'xhdpi': 96,
  'xxhdpi': 144,
  'xxxhdpi': 192
};

async function main() {
  // 安卓启动器图标（方形 + 圆形）
  for (const [density, size] of Object.entries(densities)) {
    const dir = path.join(androidDir, `mipmap-${density}`);
    if (!fs.existsSync(dir)) continue;
    await sharp(svg).resize(size, size).png().toFile(path.join(dir, 'ic_launcher.png'));
    await sharp(svg).resize(size, size).png().toFile(path.join(dir, 'ic_launcher_round.png'));
    const fgSize = Math.round(size * 1.5);
    await sharp(svg).resize(fgSize, fgSize).png().toFile(path.join(dir, 'ic_launcher_foreground.png'));
    console.log(`android ${density}: ${size}px`);
  }

  // 启动画面图标
  for (const [density, size] of Object.entries(densities)) {
    for (const prefix of ['drawable', 'drawable-port', 'drawable-land']) {
      const dir = path.join(androidDir, prefix + (density === 'mdpi' ? '' : `-${density}`));
      if (!fs.existsSync(dir)) continue;
      await sharp(svg).resize(size * 2, size * 2).png().toFile(path.join(dir, 'splash.png'));
    }
  }

  // Electron 图标（512px）
  const electronDir = path.join(root, 'electron');
  await sharp(svg).resize(512, 512).png().toFile(path.join(electronDir, 'icon.png'));
  console.log('electron icon.png');
  console.log('done');
}

main().catch((e) => { console.error(e); process.exit(1); });
