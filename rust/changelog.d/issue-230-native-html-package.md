---
bump: patch
---
Document how npm consumers parse native HTML, traverse its syntax links and
convert UTF-8 spans to JavaScript string offsets. Exercise the public HTML
parser in the offline npm package consumer. Check the published crate and npm
revisions against the same release commit. Reuse verified grammar binaries
during publication and check recursive parsing, emission, span search and
dependency security in the installed npm release.
