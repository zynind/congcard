/**
 * Runs every group of wire.test.ts at the same time, each with a server of its own.
 * The tests mostly wait for real time to pass, so together they take about as long as the slowest group.
 */
import { join } from "node:path";

const file = join(import.meta.dir, "wire.test.ts");
const source = await Bun.file(file).text();
const groups = [...source.matchAll(/^describe\("([^"]+)"/gm)].map((match) => match[1]!);

// A test that belongs to no group would be left out without a word.
const outside = source.match(/^(?:it|test|describe)\b(?!\("[^"]+", (?:async )?\(\) => \{$).*|^(?:it|test)\(.*/m);
if (!groups.length || new Set(groups).size !== groups.length || outside) {
  throw new Error(`Every test of wire.test.ts must be in a describe("name", () => { with its own name. ${outside?.[0] ?? ""}`);
}

const failed: string[] = [];
await Promise.all(
  groups.map(async (group) => {
    const pattern = `^${group.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `;
    const run = Bun.spawn([process.execPath, "test", file, "-t", pattern], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
    if (code !== 0) failed.push(group);
    console.log(`\n=== ${group}: ${code === 0 ? "passed" : `failed (${code})`}\n${out}${err}`);
  })
);

console.log(failed.length ? `\nFailed: ${failed.join(", ")}` : `\nAll ${groups.length} groups passed.`);
process.exit(failed.length ? 1 : 0);
