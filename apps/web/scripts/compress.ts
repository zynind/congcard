/** Puts a Brotli and a gzip copy next to every text file of the build, so the server never compresses anything. */
import { readdirSync } from "node:fs";
import path from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const root = path.join(import.meta.dir, "../out");
let before = 0;
let after = 0;
for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(css|html|js|json|svg|txt)$/.test(entry.name)) continue;
  const file = path.join(entry.parentPath, entry.name);
  const bytes = new Uint8Array(await Bun.file(file).arrayBuffer());
  // A small file does not get smaller by more than its extra headers.
  if (bytes.length < 1_024) continue;
  const brotli = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } });
  await Bun.write(`${file}.br`, brotli);
  await Bun.write(`${file}.gz`, gzipSync(bytes, { level: 9 }));
  before += bytes.length;
  after += brotli.length;
}
console.log(`Compressed ${Math.round(before / 1_024)} kB of text to ${Math.round(after / 1_024)} kB`);
