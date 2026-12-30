---
bump: patch
---

### Fixed
- Follow local schema references during JSON recovery and reject grammar intersections that would admit invalid properties or items.
- Preserve decimal and date readings of ambiguous numbers and recognize standalone scale words.
- Restore PDF fonts across graphics state changes, bound repeated form expansion and omit directly hidden WordprocessingML runs from visible text.
- Match German sharp s with ss during case-insensitive quote and word lookup while preserving complete source spans.
