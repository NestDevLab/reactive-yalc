---
"@reactive-yalc/ui": minor
---

Add a versioned chat gateway, a composed chat panel, and reusable message list, composer, participant list, and status badges.

Add an optional host state store for sharing drafts and reading positions between surfaces.

Retry uncertain sends across surfaces with the original prepared request. If that request is unavailable, keep the uncertainty warning and explicit fresh-send action through draft edits. Clear matching drafts when history confirms the original submission and preserve different edits as new drafts. Keep keyboard focus in the transcript when the final history page loads, including inside shadow roots.
