import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import sharp from 'sharp';

const ROOT = new URL('../public/images', import.meta.url).pathname;
const MAX_EDGE = 1280;
const MIN_BYTES = 40 * 1024;
const JPEG_QUALITY = 78;
const PNG_QUALITY = 80;

/** @param {string} directory @returns {Promise<string[]>} */
async function listImages(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory()) return listImages(fullPath);
      return /\.(jpe?g|png)$/i.test(entry.name) ? [fullPath] : [];
    }),
  );
  return nested.flat();
}

async function main() {
  const files = await listImages(ROOT);
  let beforeBytes = 0;
  let afterBytes = 0;
  let optimizedCount = 0;

  for (const file of files) {
    const info = await stat(file);
    beforeBytes += info.size;
    if (info.size < MIN_BYTES) {
      afterBytes += info.size;
      continue;
    }

    const input = await readFile(file);
    const meta = await sharp(input).metadata();
    let pipeline = sharp(input).rotate();
    if ((meta.width ?? 0) > MAX_EDGE || (meta.height ?? 0) > MAX_EDGE) {
      pipeline = pipeline.resize(MAX_EDGE, MAX_EDGE, {
        fit: 'inside',
        withoutEnlargement: true,
      });
    }

    const ext = extname(file).toLowerCase();
    const output =
      ext === '.png'
        ? await pipeline.png({ compressionLevel: 9, palette: true, quality: PNG_QUALITY }).toBuffer()
        : await pipeline.jpeg({ quality: JPEG_QUALITY, mozjpeg: true, progressive: true }).toBuffer();

    if (output.length < input.length) {
      await writeFile(file, output);
      afterBytes += output.length;
      optimizedCount += 1;
    } else {
      afterBytes += input.length;
    }
  }

  console.log(
    JSON.stringify({
      files: files.length,
      optimizedCount,
      beforeMB: Number((beforeBytes / 1048576).toFixed(2)),
      afterMB: Number((afterBytes / 1048576).toFixed(2)),
    }),
  );
}

main();
