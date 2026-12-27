/**
 * Loads the TypeScript engine with a mirror around it: `bun test --preload` this file, and every call a test makes
 * runs on the Rust engine as well.
 */
import { plugin } from "bun";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const here = import.meta.dir;
const engine = resolve(here, "../../server/src/engine");
const copy = resolve(here, "../target/parity/game.ts");

/** Same source, but every random number is recorded for the other engine. */
function recorded(path: string): string {
  const source = readFileSync(path, "utf8")
    .replace('from "node:crypto"', `from "${here}/tape.ts"`)
    .replaceAll("Math.random()", "random()")
    .replaceAll(/from "(\.\.?\/[^"]+)"/g, (_, target: string) => `from "${resolve(dirname(path), target)}"`);
  return `import { random } from "${here}/tape.ts";\n${source}`;
}

/**
 * The one known difference: TypeScript leaves players out of seat order when a full room stops waiting players from
 * joining, and then picks the next host in that order. Rust always goes by seat.
 */
function sortedAfterPromotion(source: string): string {
  const early = /(!dropLastBot\(state\)\) \{\n\s+)return;(\n\s+\}\n\n\s+const team)/;
  if (!early.test(source)) throw new Error("promoteWaitingPlayers has changed; review this patch");
  return source.replace(early, "$1state.players.sort((a, b) => a.seat - b.seat);\nreturn;$2");
}

mkdirSync(dirname(copy), { recursive: true });
writeFileSync(copy, sortedAfterPromotion(recorded(`${engine}/game.ts`)));
const repeated = [...readFileSync(`${here}/mirror.ts`, "utf8").matchAll(/^export const (\w+): typeof real/gm)].map((match) => match[1]);

plugin({
  name: "parity",
  setup(build) {
    build.onLoad({ filter: /server\/src\/engine\/game\.ts$/ }, () => ({
      contents: `export * from "${copy}";\nexport { ${repeated.join(", ")} } from "${here}/mirror.ts";`,
      loader: "ts"
    }));
    build.onLoad({ filter: /server\/src\/engine\/modes\/(flip|standard)\.ts$/ }, ({ path }) => ({
      contents: recorded(path),
      loader: "ts"
    }));
  }
});
