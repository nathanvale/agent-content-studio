---
agent-content-studio: patch

---

Pin the tools a Setup needs in .config/mise.toml (Node.js, Python, uv, nlm from notebooklm-mcp-cli, wrangler and gog) with a checksum lock for Linux and macOS, plus the uv dependency lock mise writes for nlm, so mise install gives every machine the same versions. wrangler has its dependency lock too, which mise applies under its default npm installer, aube; a machine set to install through npm gets the pinned wrangler version without it.
