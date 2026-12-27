// Run from apps/web before rendering studio.py. Blender reads these prints as sRGB.
import { readFile } from "node:fs/promises";
import sharp from "sharp";

const sprite = await readFile("public/sprites/card-icons.svg", "utf8");
const save = (input, name) => sharp(input).resize(1000, 1400).png().toFile(`art/table/${name}.png`);
await save("public/table/crest.svg", "crest");
for (const [name, value, light, dark] of [
  ["red", 7, "#ed4639", "#a41125"], ["blue", 2, "#197bd6", "#0e339c"],
  ["green", 4, "#17a365", "#035636"], ["yellow", 5, "#fbbd26", "#cf7406"]
]) {
  const path = sprite.split(`id="icon-color-${name}"`)[1].split("</symbol>")[0].split('d="')[1].split('"')[0];
  const corner = `<text x="66" y="106" font-size="84">${value}</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1400" viewBox="0 0 500 700">
    <defs><linearGradient id="ink" x2=".6" y2="1"><stop stop-color="${light}"/><stop offset="1" stop-color="${dark}"/></linearGradient></defs>
    <rect width="500" height="700" fill="#fff7e5"/><rect x="15" y="15" width="470" height="670" rx="36" fill="url(#ink)"/>
    <g fill="#fff9eb" font-family="Arial Black,Arial" font-weight="900" text-anchor="middle">
      ${corner}<g transform="rotate(180 250 350)">${corner}</g>
      <ellipse cx="250" cy="350" rx="177" ry="242" fill="none" stroke="#ffeda5" stroke-width="4"/>
      <path d="${path}" transform="translate(178,156) scale(3)"/>
      <text x="250" y="519" font-size="272">${value}</text>
    </g>
  </svg>`;
  await save(Buffer.from(svg), name);
}
