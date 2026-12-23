# Bun lint plugin

`ryot-plugin.ts` holds the repository's `ryot/*` rules, enabled in the root `bunfig.toml` and
tested by `ryot-plugin.test.ts` (`bun turbo run test --filter=@ryot-io/workspace`).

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

`ryot/no-filler-phrases` checks the same places in the website, the product facts it shares with the
docs, and the email templates. Its word list is `fillerPhrase` in `@ryot-io/i18n/compiler/phrases`,
which the English catalogs and the docs also use.

`ryot/no-untranslated-props` checks literal text in user-facing JSX attributes such as `label`,
`placeholder` and `aria-label`. The built-in `react/jsx-no-literals` rule checks JSX children.

Workspace checks run `bun lint` with type information and Perfectionist, followed by
`effect-tsgo diagnostics --strict` for the Effect rules configured in `tsconfig.effect.json`.
Both commands fail on warnings. Plugin builds use their own [lint configuration](../../packages/plugin-build/plugin-lint.toml).
