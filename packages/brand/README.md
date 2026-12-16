# Brand

`@ryot-io/brand` is the single source of Ryot's visual identity: a pine frame, an ember accent, plain
neutral surfaces with a slight green tint, and self-hosted variable fonts.

- `src/palette.ts` holds every color token for the light and dark themes, the `pine` surface
  overrides, radii, elevation and font families. TypeScript consumers such as emails and native
  configuration import these values.
- `bun run build` writes `dist/palette.css` from it: root tokens per theme, chosen by
  `prefers-color-scheme` or `data-theme`, and a `[data-surface="pine"]` scope that re-points the same
  semantic tokens for content placed on pine, such as navigation and the website's hero band.
  Components inside a pine surface keep using `text`, `text-muted`, `surface-2` and `focus`.
- `src/ryo.ts` holds the static geometry of Ryo, the flame mascot: its outline, highlights, eyes,
  idle mouth and flame gradient. The client sprite animates moods over it and the website draws it
  still. Ink and cheeks take the `accent-ink` and `group-crimson` tokens.
- The app and plugin frames import `app-fonts.css` after `palette.css` to use Geist for both text
  and headings. The website, docs and extension import `fonts.css` for Sofia Sans and Sofia Sans
  Condensed.
  `@ryot-io/plugin-ui-sdk/theme.css` maps the tokens to Tailwind utilities.
- The contrast test holds every text pair to 4.5:1 and every boundary to 3:1, on root and pine
  surfaces in both themes.

| Role    | Token                                   | Use                                                   |
| ------- | --------------------------------------- | ----------------------------------------------------- |
| Pine    | `pine` surface, `brand`                 | Navigation, selection, brand bands                    |
| Figures | `brand-text`, `brand-soft`, `success`   | Counts, completion and selected content               |
| Ember   | `accent`, `accent-text`, `focus`        | The one primary action, progress, Ryo and focus rings |
| Neutral | `bg`, `surface`, `surface-2`, `text`... | Everything else                                       |

The production image ships `dist/` alongside the compiler workspace sources.
