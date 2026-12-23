**Checks or `.github` changes** — <!-- Every PR must declare at the top whether it touches checks or .github. Answer yes or no. If yes, list the files and explain the effect on validation or delivery. -->

## Intent

<!-- Read both AGENTS.md and docs/engineering-principles.md before planning a change. Describe one outcome and link the relevant issue if applicable. -->

## yalc reuse

| Component, hook or token | Used? | Reason and evidence (`file:line`) |
| --- | --- | --- |
| | | |

## Consumers verified

<!-- Name the real consumers you checked, including the simplest one. Describe how you checked each and what you observed. Include the relevant props, themes, viewport sizes or input methods. -->

## Risk and compatibility

<!-- Cover public props and types, controlled and uncontrolled state, keyboard and screen reader behavior, theme tokens, data handling, and any migration or rollout impact. -->

## Validation evidence

- [ ] Focused tests for the changed behavior passed
- [ ] `npm run ci:checks` passed on this exact head
- [ ] `npm run test:browser` passed or its absence is explained
- [ ] Documentation and a changeset are included where required

Commands and results:

```text
Add exact commands and final results here.
```

## Independent review

- [ ] Reviewer is neither the author nor the latest pusher
- [ ] Reviewer inspected the current diff and affected component contracts
- [ ] Reviewer assessed correctness, accessibility, compatibility, state ownership, failure paths, tests and documentation
- [ ] All blocking findings and review conversations are resolved on the current head

Reviewer evidence:

<!-- Link the approval. For design findings, cite file:line and explain how the code became harder to understand, change or test. -->
