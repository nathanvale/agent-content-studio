---
agent-content-studio: patch

---

Pin the tools a Setup needs in .config/mise.toml (Node.js, Python, uv, nlm from notebooklm-mcp-cli, wrangler and gog) with a checksum lock for Linux and macOS, plus the dependency locks mise writes for nlm and wrangler, so mise install gives every machine the same versions.
