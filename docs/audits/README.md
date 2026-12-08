# Audits

This folder holds one summary file per audit run: `<YYYY-MM-DD>-<kind>.md`, where the kind is `security`, `performance` or `legal`. A second run of the same kind on the same day gets the suffix `-2`. File names sort by date, so there is no index.

- Publish a summary of resolved findings after verification. Report outstanding security findings privately via [SECURITY.md](../../SECURITY.md).
- **When audits run:** a major release runs security, performance and legal audits across the repository; later releases run them as needed.
- **Security takes two passes:** security audits run as two independent passes that are not shown each other's findings, recorded together with the overlap and triaged union.
- **What each file records:**
  - the date and scope;
  - what was fixed;
  - how the fix was verified.
- **Full reports:** detailed working transcripts stay outside the repository.
