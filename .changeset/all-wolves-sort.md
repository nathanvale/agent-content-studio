---
agent-content-studio: patch

---

Keep Settings and staged Keep copies are now read and written through the kernel's rooted file reader and writer, which refuse symbolic links, hard links and anything that is not a regular file. A user Layer settings.json over 64 KiB is now refused with a repair to shrink it.
