---
agent-content-studio: patch

---

Pin the tools a Setup needs in .config/mise.toml (Node.js, Python, uv, nlm from notebooklm-mcp-cli, wrangler and gog) with a checksum lock for Linux and macOS, plus the uv dependency lock mise writes for nlm, so mise install gives every machine the same versions. wrangler is pinned by version only, because mise writes its dependency lock only under the aube installer, and choosing that installer in the repository config would need mise trust.
