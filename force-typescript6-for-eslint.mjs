#!/usr/bin/env node
// @stack-waiver id=repo-quality-force-ts6-mjs reason="Published npm ESM launcher must stay JavaScript so Node can import the TypeScript hook without a separate compile step."
await import("./force-typescript6-for-eslint/index.mjs");
