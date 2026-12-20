---
agent-content-studio: patch

---

Pin the agent CLI kernel at 192ece7, whose rooted writes fsync and take a mode and a create-only option. Catalogue records (Jobs, Artifacts, Episode GUIDs and audio) are now written through it: each record is written with mode 0600, a GUID is created only once without replacing an existing one, and a record that is a link or special file is refused with a repair instead of written through. A Keep run whose gog never started now says so instead of failing to read its output; the executable bundle is rebuilt.
