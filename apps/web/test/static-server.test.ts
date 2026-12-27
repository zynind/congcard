import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SCRIPT = path.join(process.cwd(), "scripts/serve.ts");
const root = mkdtempSync(path.join(tmpdir(), "congcard-site-"));
const files: Record<string, string> = {
  "index.html": "<p>home</p>",
  "index.txt": "home data",
  "room.html": "<p>room</p>",
  "room.txt": "room data",
  "room/__next._tree.txt": "room tree",
  "404.html": "<p>missing</p>",
  "table/deck.mp4": "abcdefghijkl",
  "audio/cat.mp3": "0123456789",
  "_next/static/chunks/a.js": "let a = 1;".repeat(200)
};

let server: ChildProcess;
let port = 0;

function start(...args: string[]): Promise<{ child: ChildProcess; output: string; code: number | null }> {
  const child = spawn("bun", [SCRIPT, ...args], { env: { ...process.env, PORT: "0" } });
  let output = "";
  return new Promise((resolve) => {
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      if (/on port \d+/.test(output)) resolve({ child, output, code: null });
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("close", (code) => resolve({ child, output, code }));
  });
}

/** fetch() would tidy the path and unpack the answer. */
function get(url: string, headers: Record<string, string> = {}, method = "GET") {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>((resolve, reject) => {
    const call = request({ port, path: url, headers, method, host: "127.0.0.1" }, (response) => {
      const parts: Buffer[] = [];
      response.on("data", (part: Buffer) => parts.push(part));
      response.on("end", () => resolve({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(parts) }));
    });
    call.on("error", reject);
    call.end();
  });
}

beforeAll(async () => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  writeFileSync(path.join(root, "_next/static/chunks/a.js.gz"), gzipSync(files["_next/static/chunks/a.js"]!));
  const started = await start(root);
  server = started.child;
  port = Number(/on port (\d+)/.exec(started.output)?.[1]);
});

afterAll(() => {
  server.kill();
  rmSync(root, { recursive: true, force: true });
});

describe("static server", () => {
  it("answers every room with the one room page, and never lets a page be stored", async () => {
    for (const [url, text] of [
      ["/", "<p>home</p>"],
      ["/?a=1", "<p>home</p>"],
      ["/index.txt", "home data"],
      ["/room/ABC234", "<p>room</p>"],
      ["/room/abc234?from=chat", "<p>room</p>"],
      ["/room/ABC234.txt?_rsc=1", "room data"],
      ["/room/ABC234/__next._tree.txt", "room tree"]
    ] as const) {
      const answer = await get(url);
      expect([url, answer.status, answer.body.toString()]).toEqual([url, 200, text]);
      expect(answer.headers["cache-control"]).toContain("no-store");
      expect(answer.headers["content-type"]).toMatch(url.includes(".txt") ? /^text\/plain/ : /^text\/html/);
      expect(answer.headers["x-frame-options"]).toBe("DENY");
    }
    const slash = await get("/room/ABC234/?a=1");
    expect([slash.status, slash.headers.location]).toEqual([308, "/room/ABC234?a=1"]);
  });

  it("answers what does not exist with 404, and nothing outside the folder", async () => {
    for (const url of ["/nope", "/room/a/b", "/../package.json", "/%2e%2e/package.json", "//evil.example/", "/audio"]) {
      const answer = await get(url);
      expect([url, answer.status, answer.body.toString()]).toEqual([url, 404, "<p>missing</p>"]);
    }
    // An old page asking for the script of an old build must not get a page instead.
    const script = await get("/_next/static/chunks/old.js");
    expect([script.status, script.headers["content-type"]]).toEqual([404, "text/plain; charset=utf-8"]);
    expect(script.headers["cache-control"]).toContain("no-store");
    expect((await get("/%E0%A4%A")).status).toBe(400);
    expect((await get("/", {}, "POST")).status).toBe(405);
  });

  it("streams the landing animation with the right type and byte range", async () => {
    const clip = await get("/table/deck.mp4?v=1", { Range: "bytes=3-5" });
    expect(clip.status).toBe(206);
    expect(clip.headers).toMatchObject({ "content-type": "video/mp4", "content-range": "bytes 3-5/12" });
    expect(clip.body.toString()).toBe("def");
  });

  it("answers a health check that does not name the host", async () => {
    const answer = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, "127.0.0.1", () => socket.write("GET / HTTP/1.0\r\n\r\n"));
      socket.once("data", (data) => {
        resolve(data.toString().split("\r\n")[0]!);
        socket.destroy();
      });
      socket.on("error", reject);
    });
    expect(answer).toContain(" 200 ");
  });

  it("sends compressed copies only to those who take them", async () => {
    const url = "/_next/static/chunks/a.js";
    const packed = await get(url, { "Accept-Encoding": "br, gzip" });
    expect(packed.headers).toMatchObject({ "content-encoding": "gzip", vary: "Accept-Encoding", "cache-control": "public, max-age=31536000, immutable" });
    expect(packed.body.equals(gzipSync(files["_next/static/chunks/a.js"]!))).toBe(true);
    const plain = await get(url, { "Accept-Encoding": "gzip;q=0" });
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.body.toString()).toBe(files["_next/static/chunks/a.js"]);
  });

  it("sends parts of a file, which Safari needs for sound", async () => {
    const part = async (range: string) => {
      const answer = await get("/audio/cat.mp3", { Range: range });
      return [answer.status, answer.body.toString(), answer.headers["content-range"]];
    };
    expect(await part("bytes=0-1")).toEqual([206, "01", "bytes 0-1/10"]);
    expect(await part("bytes=7-")).toEqual([206, "789", "bytes 7-9/10"]);
    expect(await part("bytes=-3")).toEqual([206, "789", "bytes 7-9/10"]);
    expect(await part("bytes=5-500")).toEqual([206, "56789", "bytes 5-9/10"]);
    expect(await part("bytes=10-")).toEqual([416, "", "bytes */10"]);
    for (const whole of ["bytes=0-1,3-4", "bytes=5-2", "bytes=-", "lines=1-2"]) expect(await part(whole)).toEqual([200, "0123456789", undefined]);
    const head = await get("/audio/cat.mp3", {}, "HEAD");
    expect([head.status, head.headers["content-length"], head.body.length]).toEqual([200, "10", 0]);
  });

  it("does not send a picture or sound again that has not changed", async () => {
    const { etag } = (await get("/audio/cat.mp3")).headers;
    expect((await get("/audio/cat.mp3", { "If-None-Match": String(etag) })).status).toBe(304);
    expect((await get("/audio/cat.mp3", { "If-None-Match": 'W/"other"' })).status).toBe(200);
  });

  it("takes the options of `next start`, which the host has in its start command", async () => {
    const free = port === 45_671 ? 45_672 : 45_671;
    const { child, output } = await start(root, "-H", "127.0.0.1", "-p", String(free));
    child.kill();
    expect(output).toContain(`on port ${free}`);
  });

  it("refuses to start without a built site", async () => {
    const empty = mkdtempSync(path.join(tmpdir(), "congcard-empty-"));
    const { code, output } = await start(empty);
    rmSync(empty, { recursive: true });
    expect(code).toBe(1);
    expect(output).toContain("bun run build");
  });
});
