# Oxlint plugin

`ryot-plugin.mjs` holds the repository's `ryot/*` rules, enabled in the root `.oxlintrc.json` and
tested by `ryot-plugin.test.mjs` (`node --test`, part of `bun run check:tooling`).

Client sources (kernel client, kernel renderers, the UI and client SDKs, and `plugins/*/client`,
excluding tests) enable three copy and UI rules over every string literal, template literal part and
JSX text, because class names reach components through constants and helpers as well as
`className`. Their token patterns are narrow so ordinary text does not match:

- `ryot/no-off-scale-text-size`: no `text-[<n>px|rem|em]` or default Tailwind sizes (`text-xs`
  to `text-9xl`); use the theme type scale. Touch text inputs keep 16px with `text-base` beside a
  `pointer-fine:` scale size, or with `pointer-coarse:text-base`.
- `ryot/no-uppercase-tracking`: no `uppercase` or `tracking-wide|wider|widest` class tokens.
- `ryot/no-dot-separator`: no `" · "` joins (or a lone `"·"` string); compose with an ICU message or
  a list formatter. A decorative `<span aria-hidden>·</span>` between elements is allowed.
