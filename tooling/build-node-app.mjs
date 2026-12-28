// Bundles a Node app (apps/api, apps/worker, apps/scheduler) into dist/main.js.
// Run from the app directory: `node ../../tooling/build-node-app.mjs`.
//
// Our own @colophon/* workspace packages are TypeScript sources, so they are bundled in.
// npm dependencies stay external: they are installed in the Docker image by `pnpm deploy`
// (some, like BullMQ, load files from disk at runtime and cannot be bundled safely).
import { build } from 'esbuild';

/** @type {import('esbuild').Plugin} */
const externalizeNpmPackages = {
  name: 'externalize-npm-packages',
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, (args) =>
      args.path.startsWith('@colophon/') ? undefined : { path: args.path, external: true },
    );
  },
};

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  logLevel: 'info',
  plugins: [externalizeNpmPackages],
});
