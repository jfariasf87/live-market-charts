// This build step runs directly in Node, outside the browser bundle.
const { existsSync, readdirSync, readFileSync, statSync, writeFileSync } =
  process.getBuiltinModule('node:fs');
const { extname, join } = process.getBuiltinModule('node:path');
const { brotliCompressSync, constants, gzipSync } = process.getBuiltinModule('node:zlib');

const PAGE_EXTENSIONS = new Set(['.js', '.css', '.html', '.svg', '.json', '.webmanifest']);
const MIN_BYTES = 1_024;

function writeSidecar(path: string, compressed: Buffer): void {
  if (existsSync(path) && readFileSync(path).equals(compressed)) return;
  writeFileSync(path, compressed);
}

/** Builds the static server's sidecars beside the original page files. */
export function precompress(root: string): void {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      precompress(path);
    } else if (
      entry.isFile() &&
      PAGE_EXTENSIONS.has(extname(entry.name)) &&
      statSync(path).size >= MIN_BYTES
    ) {
      const source = readFileSync(path);
      writeSidecar(
        `${path}.br`,
        brotliCompressSync(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }),
      );
      writeSidecar(`${path}.gz`, gzipSync(source, { level: 9 }));
    }
  }
}

if (import.meta.main) precompress('dist');
