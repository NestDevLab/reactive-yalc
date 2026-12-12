---
"@reactive-yalc/ui": minor
---

Add a versioned chat gateway, a composed chat panel, and reusable message list, composer, participant list, and status badges.

Add an optional host state store for sharing drafts and reading positions between surfaces.

Retry uncertain sends across surfaces with the original prepared request. If that request is unavailable, show the uncertainty and offer a fresh send. Retire confirmed drafts and preserve newer edits. Keep keyboard focus in the transcript when the final history page loads, including inside shadow roots.
