# Client UI SDK

- Keep shared rules/keyframes in `theme.css`; token values belong to `@ryot-io/brand`. Ship no component stylesheets. Every mapped token needs a root value there.
- Read the README's Visual Foundations before adding a token, size, or variant. Add no decorative variants (eyebrow labels, badge dots, icon tiles, loading shimmer).
- Use theme tokens and shared components, not per-screen restyling. Plugin documents lack kernel `ui-*` utilities; size touch controls with pointer variants and keep touch text inputs at least 16px.
- `theme.css` stops animation under reduced motion in every document; add `motion-reduce:` variants only where a reduced alternative differs from no motion. Keep Tailwind source scannable and review compiler allowlists for new runtime dependencies/export subpaths.
- Keep `PropertySchema`, icons, and sync marks on their existing subpaths. `EntityArtWell` is the missing-image primitive. Components draw their own control icons; callers pass icons only as content (`ScreenFrame` `titleIcon` names an `AppIcon`). Forms receive upload transport rather than client capabilities.
- Read `README.md` before changing `ScreenFrame`: it owns chrome and safe-area arithmetic, never a scroll container or caller-supplied responsive layout.
- Compose radio behavior, keyboard/pointer reordering, focus visibility, and modal dismissal through shared primitives, not consumer copies.
- Compose overlays with the SDK-owned Base UI primitives. Keep portals and shortcut scopes document-local and register only semantic Back behavior.
- `index.tsx` and the other `package.json` export entry modules are aggregation points. Export only components and their client presentation helpers; environment-neutral code comes from `@ryot-io/plugin-kit`.
