#!/usr/bin/env node
// @stack-waiver id=repo-quality-skill-md-integrity-mjs reason="Published npm ESM launcher must stay JavaScript so Node can import the TypeScript cli without a separate compile step."
try {
  await import("./check-skill-md-integrity/cli.mjs");
} catch (error) {
  console.error(error);
  process.exit(1);
}
