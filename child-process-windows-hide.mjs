#!/usr/bin/env node
// @stack-waiver id=repo-quality-windows-hide-mjs reason="Published npm ESM launcher must stay JavaScript so Node can import the TypeScript scan without a separate compile step."
try {
  await import("./child-process-windows-hide/scan.mjs");
} catch (error) {
  console.error(error);
  process.exit(1);
}
