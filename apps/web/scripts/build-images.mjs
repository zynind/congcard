// Writes the WebP files in public/ from the original pictures in art/.
// Usage: node scripts/build-images.mjs (sharp comes with Next.js)
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = fileURLToPath(new URL("../", import.meta.url));

// Avatars are shown at 84 CSS pixels at most; the memes also fill the Chaos scenes, so they keep their size.
for (const [folder, edge] of [["avatars", 256], ["memes", null]]) {
  mkdirSync(`${root}public/${folder}`, { recursive: true });
  for (const file of readdirSync(`${root}art/${folder}`)) {
    const source = `${root}art/${folder}/${file}`;
    const picture = sharp(source);
    if (edge) picture.resize(edge, edge, { fit: "inside", withoutEnlargement: true });
    const output = await picture.webp({ quality: 88, alphaQuality: 95 }).toBuffer();
    const name = file.replace(/\.\w+$/, ".webp");
    writeFileSync(`${root}public/${folder}/${name}`, output);
    console.log(`${folder}/${name} ${statSync(source).size} -> ${output.length} bytes`);
  }
}
