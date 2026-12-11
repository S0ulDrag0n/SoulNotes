import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  output: 'standalone',
  reactCompiler: true,
  // NOTE (2026-12-11): the server resolves its config at RUNTIME with
  // join(process.cwd(), CONFIG_PATHS.primary) — src/lib/load-config.ts:107,
  // src/app/api/config/route.ts:28. Because the joined segment is an imported
  // constant rather than a literal, Next's file tracer cannot prove which file that
  // path means and falls back to emitting the WHOLE project root: every route's
  // .nft.json listed 14,983 files, so .next/standalone grew to 22.6 GB (a duplicate
  // of the Rust target/) and contained byte-identical copies of the gitignored
  // config.yml / config.local.yml — machine tokens inside a deployable artifact.
  // `outputFileTracingExcludes` does not fix it here: Next joins the pattern with the
  // app dir and hands picomatch a backslash-separated path while leaving the pattern
  // un-normalised (collect-build-traces.js:510-521), so nothing matches on Windows.
  // The deterministic guard is scripts/prune-standalone.js, run by `npm run build`.
  env: {
    isTauri: process.env.TAURI === 'true' ? 'true' : 'false',
  },
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
