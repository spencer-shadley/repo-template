/** Forward only the sibling preload. Replaying execArgv wholesale can re-run an eval or debugger. */
export function siblingImportArgs(): string[] {
  for (const [index, arg] of process.execArgv.entries()) {
    if (arg !== "--import" && !arg.startsWith("--import=")) continue;
    const target = arg === "--import" ? process.execArgv[index + 1] : arg.slice("--import=".length);
    if (target && /(?:^|[\\/])fleet-sibling-resolve(?:[\\/]register)?\.mjs$/.test(target)) {
      return ["--import", new URL("./register.mjs", import.meta.url).href];
    }
  }
  return [];
}
