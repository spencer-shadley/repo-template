#!/usr/bin/env node
// @stack-waiver id=repo-quality-user-surface-mjs reason="Published npm ESM launcher must stay JavaScript so Node can import the TypeScript cli without a separate compile step."
try {
  await import("./lint-user-surface-leaks/cli.mjs");
} catch (error) {
  console.error(error);
  process.exit(1);
}
