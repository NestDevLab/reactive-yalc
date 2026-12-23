# Engineering principles

Read this guide before planning a change to `@reactive-yalc/ui`. The shared guidance lives in
NestJS YALC. Read [Principles][principles], [Code design][design] and [Design patterns][patterns]
there. The examples below show how to apply that guidance to React.

> The shared links target `dev` and may be unavailable while
> [NestJS YALC #180](https://github.com/NestDevLab/nestjs-yalc/pull/180) is open.
> After it merges, verify all three links, update any changed anchors and remove this note.

## Use the framework itself

Build generic, brandable components here. Applications compose them and supply only the content
and configuration for their UI. Keep product decisions in the application and pass the resulting
values and callbacks into the library.

Start with an existing component. If two screens need the same interaction, extend the shared
component and keep the differences in props. For example, [`MarketingLanding`][landing] passes
the brand name, logo and locale options into `SiteHeader`, which reuses `LocaleSwitcher`.
A new brand can change those values without maintaining its own header.

## Component design

### Compose components instead of subclassing them

Give callers a slot when they need to supply markup. [`ConversationSurface`][slots] accepts
a header, transcript children and optional controls. [`ChatPanel` supplies the composer][panel]
and [renders `MessageList` as a child][messages]. A different composer can use the same surface.

### Give each value one owner

Use a controlled prop when the caller must coordinate a value across views. For a self-contained
interaction, use uncontrolled state and let the caller set an initial default.

[`DataTable` initializes local state][defaults] from `defaultSort` and `defaultSelectedKeys`.
Its [change handlers][controlled] update local state only when the corresponding controlled
prop is absent. With `sort={null}`, the caller controls sorting and the table preserves
[input order][order]. Clicking a sortable header calls `onSort`. The table waits for the
caller to pass the next value.
Selection follows the same contract with `selectedKeys` and `onSelectionChange`.

### Make interactions accessible

Give scrollable content an accessible name and a way to reach it by keyboard.
[The conversation transcript][transcript] is a named region with `tabIndex={0}` and
`aria-busy`. Put concise announcements in the separate status slot so a new message
does not cause the entire history to be announced again.

### Theme through tokens

Use shared `--ryl-*` CSS custom properties with usable defaults. Add a component-specific
token when callers need a narrower override. [The conversation panel][theme] uses
`--ryl-surface` and `--ryl-text` alongside `--ryl-conversation-radius`. Keep keyboard
focus visible when branding the component, as in the [`--ryl-focus` outline][focus].

## State and data fetching

Keep temporary interaction state close to the interaction. [`useViewportPosition`][preview]
subscribes to a gesture preview while the caller owns the committed position.
[Cancel and complete][complete] both clear the preview. Only a completed change calls
`onComplete`, so [pressing Escape][escape] can discard a move without saving it.

Chat keeps network access behind an adapter supplied by the application.
The repository does not prescribe a fetching library for other components.

- Supply a [`ChatGateway`][gateway] for transport and authentication. [`ChatSession`][connect]
  reads the view, catches up on history and opens the stream from the view's checkpoint.
- For drafts and reading positions shared across surfaces, pass a [`ChatStateStore`][store].
  [The panel keys the store][session] by conversation and session. [Change `sessionKey`][identity]
  when the user's identity or access changes.
- Dispose of the previous session when its scope changes. [`dispose` and `patch`][dispose]
  abort pending work and ignore late state updates.

## Testing

Choose a test that can observe the behavior being changed.

| Behavior | Example |
| --- | --- |
| Rendered structure | [Conversation tests][structure] check slot order, the transcript's accessible name and the absence of an automatic live region. |
| State ownership | Test [uncontrolled sorting][sort] and [controlled sorting][request]. Verify both the callback and the row order before and after the caller updates the prop. |
| Asynchronous work | [The chat test][stale] changes identity while work is pending, then resolves the old requests and checks that stale content stays out of the new session. |
| Keyboard navigation and layout | [The Chromium test][keyboard] moves focus to the last cell at 320 CSS pixels and verifies that the table scrolls while the page stays in place. |

Run [`npm run ci:checks`][scripts] to typecheck, build, run the Node tests and dry-run npm
packaging. The tests import the build output. [CI runs `npm run test:browser` separately][ci]
with Playwright Chromium. Run it after building when checking layout, scrolling or focus.

[principles]: https://github.com/NestDevLab/nestjs-yalc/blob/dev/docs/engineering-principles.md#principles
[design]: https://github.com/NestDevLab/nestjs-yalc/blob/dev/docs/engineering-principles.md#code-design
[patterns]: https://github.com/NestDevLab/nestjs-yalc/blob/dev/docs/engineering-principles.md#design-patterns
[landing]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/components.tsx#L47-L92
[slots]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/conversation.tsx#L3-L16
[panel]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/chat-panel.tsx#L120-L145
[messages]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/chat-panel.tsx#L180-L192
[defaults]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/data-table.tsx#L190-L202
[controlled]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/data-table.tsx#L238-L266
[transcript]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/conversation.tsx#L34-L49
[theme]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/styles.css#L277-L290
[focus]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/styles.css#L307-L325
[preview]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/viewport-position.ts#L63-L86
[complete]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/viewport-interaction.ts#L35-L46
[store]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/chat-state-store.ts#L36-L50
[session]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/chat-panel.tsx#L77-L86
[gateway]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/chat-gateway.ts#L100-L116
[connect]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/chat-session.ts#L334-L377
[dispose]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/chat-session.ts#L161-L175
[structure]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/tests/conversation.test.mjs#L8-L28
[sort]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/tests/data-table.test.mjs#L59-L77
[request]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/tests/data-table.test.mjs#L91-L106
[stale]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/tests/chat.test.mjs#L849-L877
[keyboard]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/tests/browser/data-table.test.mjs#L47-L88
[scripts]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/package.json#L41-L50
[ci]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/.github/workflows/ci.yml#L18-L25
[escape]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/viewport-interaction.ts#L84-L87
[identity]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/chat-panel.tsx#L32-L38
[order]: https://github.com/NestDevLab/reactive-yalc/blob/2a34e6cafeee32b00b533f89344a2fb3bc367374/src/data-table.tsx#L57-L66
