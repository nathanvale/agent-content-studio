---
agent-content-studio: minor

---

Added the drive Keep Adapter: artifact promote keeps each final Artifact as a BagIt bag in a Drive folder through gog, checks every file against Drive's md5Checksum, keeps one copy per content hash, and finishes a rate-limited copy on the next promote. The folder is the keep-folder Setting in the user Layer.

The user Settings Layer is new: Proposed here, needs review. It holds the keep-folder and keep-account Settings in user state, and `artifact promote --plan` prints them with their Layer. Every gog call names the keep-account with --account, so gog with several accounts and no default still answers.
