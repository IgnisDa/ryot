# Backend SDK

- The `package.json` export entry modules are aggregation points; internal imports use defining modules in `src/core/` and `src/workflow/`.
- Export only backend-only code. Environment-neutral code comes from `@ryot-app/plugin-kit`; never re-export it here.
- Keep compiler-recognized host operation declarations in `src/core/host-contracts.ts`.
