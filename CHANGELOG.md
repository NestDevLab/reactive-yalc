# @reactive-yalc/ui

## 0.5.0

### Minor Changes

- 8af9699: Add a generic DataTable with typed columns, controlled or uncontrolled sorting and row selection,
  keyboard navigation, local horizontal scrolling, and theme tokens. Keyboard focus recovers when
  the focused grid control is removed, replaced, disabled, or hidden.
- 2a34e6c: Add a versioned chat gateway, a composed chat panel, and reusable message list, composer, participant list, and status badges.

  Add an optional host state store for sharing drafts and reading positions between surfaces.

  Retry uncertain sends across surfaces with the original prepared request. If that request is unavailable, keep the uncertainty warning and explicit fresh-send action through draft edits. Clear matching drafts when history confirms the original submission and preserve different edits as new drafts. Keep keyboard focus in the transcript when the final history page loads, including inside shadow roots.

## 0.4.0

### Minor Changes

- fed1a92: Add a controlled headless viewport-positioning hook and coordinate helpers with inset-aware bounds, thresholded pointer gestures, cancellation, keyboard movement, Escape rollback and position locking.

## 0.3.0

### Minor Changes

- 517d0f5: Add a responsive, brandable conversation surface and message component with application-owned header, composer, status, actions and keyboard slots.

## 0.2.1

### Patch Changes

- 4db959e: Require npm >= 11 for development on this repository through `devEngines`. Installing the published package is unaffected.

## 0.2.0

### Minor Changes

- f08ba80: Publish as `@reactive-yalc/ui` with a compiled ESM build, type declarations and `styles.css`; React is now a peer dependency.
