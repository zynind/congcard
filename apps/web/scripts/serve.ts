/**
 * Serves the built site: `bun scripts/serve.ts [folder] [-H host] [-p port]`, `out/` by default.
 * The options are those of `next start`, because hosts have them in their start command. PORT also sets the port.
 *
 * Any server for static files can do this if it answers /room/CODE with room.html and /room/CODE.txt with room.txt.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  // The router only takes page data as text/plain.
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp",
  ".woff2": "font/woff2"
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Content-Security-Policy": "frame-ancestors 'none'; base-uri 'self'; object-src 'none'"
};

/** Pages name the files of their own build, so a browser must never keep one past a release. */
const NEVER_STORE = "private, no-cache, no-store, max-age=0, must-revalidate";

interface StoredFile {
  path: string;
  size: number;
  type: string;
  cache: string;
  /** Null for files that are never stored, or stored for good. */
  etag: string | null;
  /** Compressed copies from scripts/compress.ts. */
  encodings: { name: "br" | "gzip"; path: string }[];
}

type Files = ReadonlyMap<string, StoredFile>;

async function readFiles(root: string): Promise<Files> {
  const names = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)));
  const known = new Set(names);
  const files = new Map<string, StoredFile>();
  for (const name of names) {
    if (/\.(br|gz)$/.test(name) && known.has(name.replace(/\.\w+$/, ""))) continue;
    const url = `/${name.split(path.sep).join("/")}`;
    const extension = path.extname(name);
    const file = Bun.file(path.join(root, name));
    const forGood = url.startsWith("/_next/static/");
    const page = extension === ".html" || extension === ".txt";
    files.set(url, {
      path: path.join(root, name),
      size: file.size,
      type: TYPES[extension] ?? "application/octet-stream",
      cache: page ? NEVER_STORE : forGood ? "public, max-age=31536000, immutable" : "public, max-age=0",
      etag: page || forGood ? null : `W/"${Bun.hash(await file.arrayBuffer()).toString(36)}"`,
      encodings: [
        ...(known.has(`${name}.br`) ? [{ name: "br" as const, path: path.join(root, `${name}.br`) }] : []),
        ...(known.has(`${name}.gz`) ? [{ name: "gzip" as const, path: path.join(root, `${name}.gz`) }] : [])
      ]
    });
  }
  return files;
}

/** Page data of a room has the name of the page plus `.txt` or `/__next….txt`. */
const ROOM = /^\/room\/[^/]+?(\.txt|\/__next[^/]*\.txt)?$/;

function findFile(files: Files, pathname: string): StoredFile | undefined {
  const page = pathname === "/" ? "/index" : pathname;
  const room = ROOM.exec(pathname);
  return files.get(page) ?? files.get(`${page}.html`) ?? (room ? files.get(`/room${room[1] ?? ".html"}`) : undefined);
}

function respond(files: Files, request: Request): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return plain(405, "Method Not Allowed", { Allow: "GET, HEAD" });
  }
  let url: URL;
  let pathname: string;
  try {
    // Some health checks send no Host header. The address is only a path then.
    url = new URL(request.url, "http://localhost");
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return plain(400, "Bad Request");
  }
  if (/^\/room\/[^/]+\/$/.test(url.pathname)) {
    return plain(308, "", { Location: url.pathname.slice(0, -1) + url.search });
  }

  const found = findFile(files, pathname);
  const missing = files.get("/404.html");
  if (found) return send(found, request, 200);
  return pathname.startsWith("/_next/") || !missing ? plain(404, "Not Found") : send(missing, request, 404);
}

function send(file: StoredFile, request: Request, status: number): Response {
  const headers = new Headers({ ...SECURITY_HEADERS, "Content-Type": file.type, "Cache-Control": file.cache });
  if (file.encodings.length > 0) headers.set("Vary", "Accept-Encoding");
  if (file.etag) {
    headers.set("ETag", file.etag);
    const seen = request.headers.get("If-None-Match")?.split(",").map((tag) => tag.trim());
    if (seen?.includes(file.etag) || seen?.includes("*")) return new Response(null, { status: 304, headers });
  }

  // Safari plays audio only from servers that send parts of a file.
  const range = status === 200 && !request.headers.has("If-Range") ? readRange(request.headers.get("Range"), file.size) : null;
  if (range === "outside") {
    headers.set("Content-Range", `bytes */${file.size}`);
    return new Response(null, { status: 416, headers });
  }
  if (range) {
    headers.set("Content-Range", `bytes ${range.start}-${range.end}/${file.size}`);
    return body(file.path, request, 206, headers, range);
  }

  const encoding = file.encodings.find(({ name }) => accepts(request.headers.get("Accept-Encoding"), name));
  if (encoding) headers.set("Content-Encoding", encoding.name);
  else headers.set("Accept-Ranges", "bytes");
  return body(encoding?.path ?? file.path, request, status, headers);
}

function body(filePath: string, request: Request, status: number, headers: Headers, range?: { start: number; end: number }): Response {
  const whole = Bun.file(filePath);
  const part = range ? whole.slice(range.start, range.end + 1) : whole;
  headers.set("Content-Length", String(part.size));
  return new Response(request.method === "HEAD" ? null : part, { status, headers });
}

function plain(status: number, text: string, headers: Record<string, string> = {}): Response {
  return new Response(text, {
    status,
    headers: { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": NEVER_STORE, ...headers }
  });
}

function accepts(header: string | null, encoding: string): boolean {
  return (header ?? "").split(",").some((entry) => {
    const [name, ...options] = entry.split(";").map((part) => part.trim().toLowerCase());
    return name === encoding && !options.some((option) => /^q=0(\.0*)?$/.test(option));
  });
}

/** Null means the whole file: no range, several ranges, or one that makes no sense. */
function readRange(header: string | null, size: number): { start: number; end: number } | "outside" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (match[1] && match[2] && Number(match[2]) < start) return null;
  return start >= size ? "outside" : { start, end };
}

const { values: options, positionals } = parseArgs({
  args: process.argv.slice(2).filter((argument) => argument !== "--"),
  options: { hostname: { type: "string", short: "H" }, port: { type: "string", short: "p" } },
  allowPositionals: true
});
const root = path.resolve(positionals[0] ?? path.join(import.meta.dir, "../out"));
const files = await readFiles(root).catch(() => null);
if (!files?.has("/index.html") || !files.has("/room.html")) {
  console.error(`No built site in ${root}. Run \`bun run build\` first.`);
  process.exit(1);
}

const server = Bun.serve({
  port: Number(options.port ?? process.env.PORT ?? 3000),
  hostname: options.hostname ?? "0.0.0.0",
  // Longer than proxies keep a connection, so that none sends a request into one that is closing.
  idleTimeout: 120,
  fetch: (request) => respond(files, request),
  error(error) {
    console.error(error);
    return plain(500, "Internal Server Error");
  }
});
console.log(`Serving ${files.size} files on port ${server.port}`);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    // Lets running downloads end, but does not wait for idle connections.
    setTimeout(() => process.exit(0), 3_000);
    void server.stop().then(() => process.exit(0));
  });
}
