# Published packages

Plugin authors install the `ryot` CLI, the plugin SDKs and Ryot's own plugins from npm. This folder
packs, validates and publishes them.

## What is published

Every workspace is `private`, so nothing can be published from the repository as it stands. A
workspace is published exactly when its `package.json` has a `publishConfig`, and only `pack.ts`
turns it into a publishable package. `check.ts` (part of `bun run check:repo`) keeps that set
consistent:

- The packages plugin authors install (`@ryot-io/cli`, the plugin SDKs and `@ryot-io/plugin-kit`,
  and the Media and Fitness plugins) must be published, and a published package may depend only on
  published packages.
- Every published package has `"version": "0.0.0"`, a `repository` that names its folder,
  `publishConfig.access: "public"`, a `README.md`, a `LICENSE` file, and `files` that list the source
  roots to include.
- Plugins are licensed under the Elastic License 2.0 and carry a copy of the root `LICENSE`. Every
  other published package is MIT.

Packages ship their TypeScript source. The CLI runs on Bun, and its compilers read the SDK sources
from their own installation. The CLI records its own version in every archive it builds, and a server
runs an archive built with its own major version and no newer than itself (see
`packages/contract/README.md`).

## Versions and channels

Every package is published at the same version, which `version.ts` derives from git:

| Trigger                       | Version                                        | npm tag                           |
| ----------------------------- | ---------------------------------------------- | --------------------------------- |
| Tag `v11.0.0`                 | `11.0.0`                                       | `latest`                          |
| Tag `v11.0.5` after `v11.1.0` | `11.0.5`                                       | `release-11.0`                    |
| Tag `v11.1.0-beta.1`          | `11.1.0-beta.1`                                | `next`                            |
| Push to `main`                | `11.0.1-develop.<commits since tag>.g<commit>` | `develop`                         |
| Pull request                  | The merge commit's develop version             | `develop` on a throwaway registry |

A develop version comes from `git describe --tags --long --match 'v[0-9]*'`, read by `parseVersion`
from `@ryot-io/contract/modules/system/version`: after a stable tag it is the next patch
(`11.0.1-develop.<commits>.g<commit>`, including the tagged commit itself at 0 commits), and after a
prerelease tag it extends that prerelease (`11.1.0-beta.1.develop.<commits>.g<commit>`), so it orders
after that prerelease and before the next. `validate.yml` gives images built from a branch or pull
request this same version and images built from a tag the tag itself, so an archive built with develop
packages runs on the `develop` image built from the same or a later commit. Pushes to `main` publish only when a
published package, these scripts, the documented plugin or a shared build input such as `bun.lock`
changed.

## Pipeline

1. `pack.ts <version> <directory>` generates plugin message modules and builds packages that publish
   `dist`. It copies the declared roots, license and README into a temporary directory per package.
   The staged manifest sets the version, resolves catalog and workspace dependencies, excludes test
   files and drops `private`, `devDependencies` and `scripts`. The script runs `bun pm pack` there,
   checks every `exports` and `bin` target and writes `packages.json` in dependency order.
2. `publish.ts <directory> <tag>` publishes those tarballs in order with `npm publish`, skipping any
   version the registry already has, so a failed run can be repeated.
3. `smoke.ts <registry> <version>` builds the plugin from the authoring guide in a temporary folder
   outside the repository, installing `@ryot-io/*` from `<registry>` with the guide's own `bun add`
   commands. It then adds the guide's backend operation, button and test, runs `bun test`, and
   rebuilds with `ryot/media` as a dependency.

Pull requests run all three against a throwaway Verdaccio registry (`registry.sh`, `verdaccio.yaml`)
in the `validate-packages` job of `.github/workflows/validate.yml`. To run them locally:

```sh
bash tooling/repository/publishing/registry.sh /tmp/ryot-npmrc
eval "$(bun tooling/repository/publishing/version.ts develop | sed 's/^/export /')"
bun tooling/repository/publishing/pack.ts "$version" /tmp/ryot-packages
NPM_CONFIG_REGISTRY=http://localhost:4873/ NPM_CONFIG_USERCONFIG=/tmp/ryot-npmrc \
  bun tooling/repository/publishing/publish.ts /tmp/ryot-packages "$tag"
bun tooling/repository/publishing/smoke.ts http://localhost:4873/ "$version"
docker rm --force ryot-package-registry
```

`.github/workflows/main.yml` packs in `pack-packages` and publishes in `publish-packages`, which runs
in the `release` environment after the images are published and before the GitHub release is
created.

## npm authentication

`publish-packages` uses npm trusted publishing: npm exchanges the job's GitHub OIDC token for a
short-lived publish token and attaches a provenance attestation. It needs `id-token: write` and npm
11.5.1 or later, which Node.js 24 provides.

npm can configure a trusted publisher only for a package that already exists, so the first release
of each package needs a token:

1. Create a granular access token on npmjs.com with read and write access to the `@ryot-io` scope,
   and save it as the `NPM_TOKEN` secret of the `release` environment. When the secret is set, the
   job writes it to an npm user config; npm still tries OIDC first.
2. Merge to `main`. `publish-packages` publishes every package under the `develop` tag. Because these
   are the first versions, npm also points `latest` at them until the first release replaces it.
3. With npm 11.15.0 or later and two-factor authentication, trust the workflow for every package:

   ```sh
   for name in $(jq -r '.[].name' packages.json); do
     npm trust github "$name" --repo IgnisDa/ryot --file main.yml --env release --allow-publish --yes
   done
   ```

   `packages.json` is in the `npm-packages` artifact of that run, or from a local `pack.ts`.

4. Delete the `NPM_TOKEN` secret and revoke the token. Optionally, set each package to require
   two-factor authentication and disallow tokens, so only the workflow can publish.

A new published package repeats steps 1 to 4 for that package.
