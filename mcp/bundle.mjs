// Bundles the MCP server into one self-contained file that the Latism site serves for download
// (client/public/latism-mcp.mjs), so people can use it without cloning this repository.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/index.ts'],
  outfile: '../client/public/latism-mcp.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  minify: true,
  legalComments: 'none',
  banner: {
    js:
      '// Latism MCP server (bundled from mcp/ in the Latism repository). Run: node latism-mcp.mjs\n' +
      'import { createRequire as __latismRequire } from "node:module"; const require = __latismRequire(import.meta.url);',
  },
});
