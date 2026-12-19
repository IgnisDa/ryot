---
title: Test your plugin
description: Run your plugin's backend scripts and screens in tests, and try it on a real server.
sidebar:
  label: Testing
  order: 7
---

You can test most of a plugin without a Ryot server: backend scripts are plain functions over an
input and a host, and screens can be mounted against a fake bridge. Then you try the whole thing on
a server.

## Let the build check it first

`ryot plugin build` already catches a lot: type errors, unknown message keys, unused messages, a
manifest that references a missing script or screen, and queries that do not fit Ryot's data model.
Run it often. To rebuild every time you save, run this from your plugin folder:

```sh
bun run build --watch
```

## Test backend scripts

Use `runSandboxTestScript` from `@ryot-io/plugin-backend-sdk/testing`. It decodes the input with
your script's schema, runs it with a host you supply and decodes the output, the same way the sandbox
does. This test checks the `water-plant` operation from [Backend code](/plugins/authoring/backend):

```ts title="backend/operations/water-plant.test.ts"
import { expect, test } from "bun:test";

import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

import waterPlant from "./water-plant.sandbox";

const host = defineSandboxTestHost(waterPlant.manifest, {});
const execution = { metadata: {}, sandboxScriptId: "test" };

test("records a watered event on the plant", async () => {
  const result = await Effect.runPromise(
    runSandboxTestScript(
      waterPlant,
      { plantId: "plant-1", wateredAt: "2026-11-30T09:00:00.000Z" },
      host,
      execution,
    ),
  );
  expect(result.output).toEqual({ plantId: "plant-1" });
  expect(result.changes?.events?.changes).toHaveLength(1);
});
```

Run it from the plugin folder:

```sh
bun test backend
```

`defineSandboxTestHost` takes the host functions your script calls, typed from its manifest. A
script that reads data needs an `executeRyotql` function that returns rows for the queries it runs;
the [fitness plugin's operation tests](https://github.com/IgnisDa/ryot/tree/main/plugins/fitness/backend/operations)
have many examples.

## Test screens

Screen tests mount a page against a fake bridge with `mountPluginPage` from
`@ryot-io/plugin-client-sdk/testing`, then check which queries it sent and what it rendered. They
need a DOM: register one in a file you pass to `bun test --preload`. The built-in plugins use
[this jsdom setup](https://github.com/IgnisDa/ryot/blob/main/packages/testing/src/dom.ts). Start
from the tests in the [fixture plugin's screens](https://github.com/IgnisDa/ryot/tree/main/plugins/fixture/client),
such as `pokemon-detail.test.tsx`.

To check text without React, `testPluginText` from `@ryot-io/plugin-client-sdk/testing` renders
your messages, and `compilePluginCatalog` from `@ryot-io/plugin-kit/testing` compiles your
catalog for tests.

## Try it on a server

Nothing replaces installing the plugin and clicking through it. Two ways to do that:

- **A Ryot server you already run.** Build, then use **Update** in **Settings → Plugins**
  each time. Raise `version` so you can tell builds apart.
- **A development server from source.** Follow [Contributing](/community/contributing) to run Ryot
  from a copy of its source code. Installing private plugins still needs
  [Ryot Pro](/self-hosting/pro-key).

Keep in mind that an update that removes or changes data types deletes or changes your test data
once you approve it, and Ryot refuses changes it can't apply, such as a new required property
without a default. While you are still changing them, uninstall and reinstall instead of updating,
after deleting the test items that block the uninstall.
