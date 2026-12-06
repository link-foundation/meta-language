---
bump: patch
---

### Fixed

- Execute Pest's ASCII, newline, input-boundary, and Unicode built-in rules in the JavaScript and Rust parsers. Apply declared whitespace and comments at Pest sequence and repetition gaps, preserve atomicity through rule calls and Links round trips, and report unknown rules and unsupported stack operations during import.
