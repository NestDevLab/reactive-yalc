# Reactive YALC

Generic, brandable React components shared across apps: layout, actions, i18n presentation,
campaign and marketing surfaces, and the app building blocks (counters, forms, ...) that more
than one app needs.

Apps sit on top of this package: they provide brand tokens, content, locale routing, images and
business rules. This package never contains tenant-specific copy, URLs, assets or rules.

## Install

```bash
npm install @reactive-yalc/ui react
```

```tsx
import { SiteHeader } from '@reactive-yalc/ui';
import '@reactive-yalc/ui/styles.css';
```

## Conversation surfaces

`ConversationSurface` provides a rounded panel with a fixed header, keyboard-scrollable
transcript and optional status, actions, composer and keyboard slots. `ConversationMessage`
provides optional metadata and actions with logical `start` / `end` alignment for RTL support.
Both accept standard HTML attributes, including `dir`, `style` and event handlers.

```tsx
import { ConversationMessage, ConversationSurface } from '@reactive-yalc/ui';
import '@reactive-yalc/ui/styles.css';

<ConversationSurface
  label="Assistant"
  transcriptLabel="Conversation history"
  header={<h1>How can we help?</h1>}
  status={<span role="status">Ready</span>}
  composer={
    <form onSubmit={handleSubmit}>
      <label htmlFor="message">Your message</label>
      <input id="message" name="message" />
      <button type="submit">Send</button>
    </form>
  }
  actions={suggestedActions}
  keyboard={virtualKeyboard}
>
  <ConversationMessage metadata="Assistant">Welcome.</ConversationMessage>
  <ConversationMessage metadata="You" alignment="end">Hello.</ConversationMessage>
</ConversationSurface>
```

All visible content is application-owned. The application supplies message identity/keys,
input state, submission, disabled controls, product actions, keyboard behavior and focus,
scroll position and a concise live region. The transcript is deliberately a named region,
not an automatic live log: streaming updates and rich interactive content should not cause
repeated announcements of the whole history. Set `busy` while transcript content is updating;
announce a useful final update through the status slot. No automatic scrolling or focus
movement is performed.

The default height is `min(48rem, 100dvh)`. Set `--ryl-conversation-height` to suit a viewport
or a bounded flex/grid parent. Large custom keyboard/composer slots must leave usable space
for the transcript; applications own responsive keyboard sizing and safe-area insets.

Brand through existing `--ryl-surface`, `--ryl-text`, `--ryl-border`, `--ryl-muted` and
`--ryl-focus` tokens, plus these optional overrides:

| Tokens | Purpose |
| --- | --- |
| `--ryl-conversation-width`, `--ryl-conversation-height` | Panel bounds |
| `--ryl-conversation-radius`, `--ryl-conversation-padding`, `--ryl-conversation-gap` | Panel shape and spacing |
| `--ryl-conversation-background`, `--ryl-font-family` | Transcript and typography |
| `--ryl-message-width`, `--ryl-message-radius`, `--ryl-message-padding` | Message bounds and spacing |
| `--ryl-message-background`, `--ryl-message-text` | Start-aligned messages |
| `--ryl-message-end-background`, `--ryl-message-end-text` | End-aligned messages |

## Chat components

Use `ChatPanel` for a complete conversation, or compose `MessageList`, `Composer`,
`ParticipantList` and `StatusBadge` with `ConversationSurface`. Pass the same
`transcriptRef` to the surface and message list when composing them directly.

```tsx
import { ChatPanel } from '@reactive-yalc/ui';
import '@reactive-yalc/ui/styles.css';

<ChatPanel
  gateway={gateway}
  conversationId={selectedConversationId}
  sessionKey={accessGeneration}
  labels={labels}
  attachmentLimits={attachmentLimits}
  renderMarkdown={renderSanitizedMarkdown}
  onSessionExpired={handleSessionExpired}
  onForbidden={handleAccessRevoked}
/>
```

- Implement `ChatGateway` with `version: CHAT_GATEWAY_VERSION`. Authorize each
  operation in the adapter or service. Map expired sessions and forbidden
  operations to the corresponding `ChatGatewayError` codes. The panel aborts
  the session, clears protected content and calls the host on either access
  failure. Change the opaque `sessionKey` when identity or grants change,
  and keep the gateway instance stable within that scope.
- Return chronological pages and a snapshot checkpoint. Stream ordered upserts
  after that checkpoint with stable message IDs and include the originating
  `clientMessageId` when confirming a send. A stream reset or explicit Reconnect
  reads a fresh view and fills any intervening history before opening the stream.
  Match repeated client IDs to the same submission on the service.
- Pass inclusive file limits in bytes and a count. The adapter receives browser
  `File` objects and owns upload preparation and service validation. Downloads are
  requested by message and attachment ID. Optional `prepareDraft` supplies typed
  host context and receives the session's abort signal. Bound any slow capture
  in that callback. The panel retains the resulting request for an explicit
  retry of the same draft.
- To keep a draft and reading position across surfaces on one device, pass a shared
  `stateStore` and use the same `conversationId` and `sessionKey`. Create one
  `createMemoryChatStateStore()` per host session or supply synchronous or
  asynchronous `get` and `set` methods. Merge the fields supplied to `set`
  into the saved state and preserve the draft's `revision`, `clientMessageId`,
  and `submittedPayload` when present. A submitted draft is blocked while its
  send is in flight. The exact prepared request, including
  its files and context, is held in memory for retries from surfaces sharing
  that store. The host's storage adapter receives only attachment metadata.
  If a submitted draft is restored without its prepared request, the panel
  shows that delivery is uncertain and offers an explicit send with a new ID.
  Edits keep that choice in place until the gateway confirms the original ID.
  Confirmation clears a draft that matches the submitted payload and preserves
  any different edits as a new draft.
  Use `labels.retryUnavailable` and `labels.sendAsNewMessage` to localize this
  flow. Reselect or remove restored attachments whose files are unavailable.
  Use `labels.reattachAttachment` to localize that prompt. Set `stateActive` to
  false for an inactive surface that stays mounted. The panel reads state when
  a surface becomes active and can load older pages to find the saved message.
- Supply localized labels, participant identities, and an optional Markdown
  renderer that handles untrusted text. The default renders plain text.
  `permissions.approve` is available to the host. The panel displays the
  awaiting-approval state and exposes an interrupt action for the active turn.
- The panel uses desktop Enter to send and coarse-pointer Enter for a newline.
  Set `enterKey` to override that choice or to enable Ctrl/Cmd+Enter. Set
  `--ryl-conversation-width` and `--ryl-conversation-height` for the host's layout,
  and use `--ryl-chat-padding`, `--ryl-chat-gap`, and the shared surface and status
  color tokens to style the panel.

## Sortable data table

`DataTable` accepts typed cell renderers and stable row keys. Use the stylesheet for default
styling and override the shared `--ryl-surface`, `--ryl-text`, `--ryl-border`, `--ryl-font-family`,
`--ryl-accent` and `--ryl-focus` tokens. Table-specific overrides include
`--ryl-table-cell-padding`, `--ryl-table-sort-gap` and `--ryl-table-selected-background`.

```tsx
import { DataTable, type DataTableColumn } from '@reactive-yalc/ui';
import '@reactive-yalc/ui/styles.css';

type Item = { id: string; name: string; quantity: number };

const columns: DataTableColumn<Item>[] = [
  { id: 'name', header: 'Name', renderCell: (row) => row.name, sort: { value: (row) => row.name } },
  { id: 'quantity', header: 'Quantity', renderCell: (row) => row.quantity, sort: { value: (row) => row.quantity } },
];

<DataTable
  label="Inventory"
  rows={[{ id: 'a', name: 'Paper', quantity: 12 }, { id: 'b', name: 'Pens', quantity: 4 }]}
  columns={columns}
  rowKey={(row) => row.id}
  selectionMode="multiple"
/>;
```

Sortable headers cycle through ascending, descending and input order. Use `sort.value` for
numbers or strings, `sort.compare` for custom ordering, or `sort: true` on a column when the
caller supplies row order. Value sorting compares numbers numerically and strings by
JavaScript string order. In ascending order, numbers precede strings and missing values
come last. Ties keep their input order in both directions.

Pass `sort` (including `null`) with `onSort` to control sorting, and `selectedKeys` with
`onSelectionChange` to control selection. Use `defaultSort` and `defaultSelectedKeys` for
initial uncontrolled state. Selection follows row keys across sorting and page changes.
In single mode, selecting another row replaces the previous selection. In multiple mode,
each row toggles independently. The caller supplies paging and empty-state content.

Tab enters the grid. Arrow keys move between cells, Home and End move to the row edges,
and Ctrl+Home and Ctrl+End move to the table corners. Space toggles a focused data row's
selection. To add links or controls, spread the second `renderCell` argument onto each
control. Enter or F2 focuses the first enabled control, Tab moves through controls in the
cell, and Escape returns focus to the cell.

If the focused control is removed, focus returns to the cell or moves to the remaining grid
tab stop. Wide tables scroll inside their own container when using the stylesheet, and keyboard
navigation brings the focused cell into view.

## Boundaries

- Put reusable components here, abstracted and generalized as much as possible.
- Keep tenant and business configuration in the consuming app.
- Style through CSS custom properties (`--ryl-*`) so each brand can map its own palette.

## Development

```bash
npm ci
npm run ci:checks   # typecheck, build, component contract tests, npm pack --dry-run
npx playwright install chromium --only-shell
npm run test:browser # Chromium regression tests using the build from ci:checks
npm run changeset   # describe a user-visible change
```

Releases use Changesets through `.github/workflows/npm-publish.yml`. A push to `main` with
pending changesets creates or updates the version PR. Merging that PR publishes package versions
that are missing from npm, pushes their Git tags, and creates GitHub releases from the changelog.
Already published versions are skipped.

Publishing uses npm trusted publishing (OIDC) with provenance from the GitHub-hosted runner in
the `npm` environment. The npm Trusted Publisher must match this repository, the workflow filename
`npm-publish.yml`, and the `npm` environment. Node 24 supplies npm >= 11.5.1, which the workflow
checks before running Changesets.

Pull requests and manual workflow runs with `publish: false` validate the package. A manual run
with `publish: true` on `main` runs the same version-or-publish process as a push to `main`.

## License

AGPL-3.0-only.

## Viewport positioning

`useViewportPosition` is a controlled, headless hook for floating surfaces. It maps normalized
coordinates (`0` = leading edge, `1` = trailing edge) onto the available travel of the **whole
surface**, accounting for its size and four optional insets. It returns `position` in CSS pixels
and `toNormalizedPosition(point)` for converting a dragged top-left position back into state.

```tsx
const [location, setLocation] = useState({ x: 1, y: 1 });
const { position, toNormalizedPosition } = useViewportPosition({
  position: location,
  viewport: { width: viewportWidth, height: viewportHeight },
  size: { width: surfaceWidth, height: surfaceHeight },
  insets: { top: 12, right: 12, bottom: bottomSafeArea + 12, left: 12 },
});
// Apply to a surface in the same viewport-local coordinate system:
const style = { position: 'fixed' as const, left: position.x, top: position.y };
// In your drag handler, subtract the pointer's grab offset before converting:
const moveTo = (left: number, top: number) =>
  setLocation(toNormalizedPosition({ x: left, y: top }));
```

The caller measures viewport and surface sizes, updates them on resize or content changes, and
owns focus, persistence and safe-area measurement. Optional gesture bindings handle pointer and
keyboard movement as described below. Keep normalized state
when dimensions change to preserve relative placement. This hook reads no DOM or browser globals
and supports server rendering. For a visual viewport, supply its width/height and translate its
offset consistently in both rendering and pointer input; document coordinates cannot be mixed
with viewport-local coordinates. Transformed fixed-position containing blocks need the same care.

Inputs are CSS pixels except normalized coordinates. Normalized values clamp to `[0, 1]`;
non-finite values fall back to zero, and negative sizes/insets clamp to zero. If the surface or
insets cannot fit, that axis pins to its leading inset (limited to the viewport extent), with
unavoidable overflow; inverse conversion returns zero on an axis with no travel.
`calculateViewportPosition` and `normalizeViewportPosition` expose the same geometry without React.

### Pointer and keyboard gestures

Pass `onComplete(nextPosition)` to store the normalized result once per completed gesture.
The hook previews movement locally; the caller must accept the completed value into controlled
`position`. Optional inputs are `locked` (default false), `threshold` (6 CSS pixels),
`keyboardStep` (10 pixels) and `fineKeyboardStep` (1 pixel with Shift).

Spread `bindings` onto a dedicated focusable handle, using `tabIndex={0}`, an accessible name
and `style={{ touchAction: 'none' }}`. Put the returned pixel `position` on the entire surface;
the handle need not be its top-left corner. Bindings ignore events from handle descendants and
non-primary/non-left pointers. They use pointer capture, preserve the grab offset and activate
only **above** the threshold. Pointer release completes once; pointercancel, lost capture,
Escape, `cancel()` and unmount roll back without completion. A completed drag suppresses its
pointer-generated click, while a subthreshold press retains normal activation.

Arrow keys preview movement with repeat support; Shift selects the fine step. The first arrow
keyup or blur completes the keyboard sequence once. Escape cancels. After Escape, `cancel()`
or locking, movement remains suppressed until all held arrow keys are released; only a fresh
press can start another sequence. Repeats arriving without an active sequence are ignored. Modified browser shortcuts
(Alt/Ctrl/Meta) pass through. Locking cancels any in-flight gesture and blocks pointer/keyboard
movement; unlocking permits new gestures. `moving` reports an active preview. Resize and inset
updates reproject without completion, and a collapsed axis retains its normalized coordinate
during gestures. The hook installs no global listeners and performs no focus movement.

```tsx
const { position, bindings, moving, cancel } = useViewportPosition({
  position: location, viewport, size, insets, locked,
  onComplete: setLocation,
});
// <button {...bindings} style={{ touchAction: 'none' }} aria-label="Move panel">Move</button>
// Position the containing surface with position.x / position.y; render moving if useful.
```
