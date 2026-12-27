// Reports the JS and CSS a route's HTML asks for before any lazy chunk loads.
// Usage: node scripts/measure-bundle.mjs [baseUrl] (needs the built site: `bun run build && bun run start`)
import { gzipSync } from "node:zlib";

const baseUrl = process.argv[2] ?? "http://127.0.0.1:3000";
const routes = ["/", "/room/ABCDEF"];

const report = {};
for (const route of routes) {
  const response = await fetch(baseUrl + route);
  if (!response.ok) throw new Error(`${route} answered ${response.status}`);
  const html = await response.text();
  const assets = new Set(
    [...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+\.(?:js|css))[^"]*"/g)].map((match) => match[1])
  );
  const totals = { files: assets.size, jsRaw: 0, jsGzip: 0, cssRaw: 0, cssGzip: 0 };
  await Promise.all(
    [...assets].map(async (asset) => {
      const file = await fetch(baseUrl + asset);
      if (!file.ok) throw new Error(`${asset} answered ${file.status}`);
      const body = Buffer.from(await file.arrayBuffer());
      const kind = asset.endsWith(".css") ? "css" : "js";
      totals[`${kind}Raw`] += body.length;
      totals[`${kind}Gzip`] += gzipSync(body, { level: 9 }).length;
    })
  );
  report[route] = { ...totals, totalGzipKB: Number(((totals.jsGzip + totals.cssGzip) / 1024).toFixed(1)) };
}

console.log(JSON.stringify(report, null, 2));
