# For Gemini-based agents

All rules live in **[AGENTS.md](./AGENTS.md)**, the single source of truth for every agent tool.
Read it first.

This file exists only because Gemini does not read `AGENTS.md` on its own. Add a pointer file for a
tool only when that tool cannot read `AGENTS.md` directly. Claude Code loads `AGENTS.md` natively,
so no prose `CLAUDE.md` is needed. Do not add a per-tool pointer for a tool that already reads
`AGENTS.md`.
