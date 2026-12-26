---
title: Run code with execute
description: How agents call Ryot capabilities from TypeScript with the execute tool.
sidebar:
  label: Run code
  order: 2
---

`execute` runs the body of an async TypeScript function with `ryot` in scope:

```ts
const collections = await ryot.call("kernel:collections.list", {});
return collections;
```

- Find capability IDs with `search`. Its `full` detail shows the input and output types that
  `ryot.call` checks. Write capability IDs as string literals; unknown IDs and wrong inputs fail type
  checking before anything runs.
- Reads run immediately, and a write that needs approval waits for it. A declined, refused or failed
  call throws an `Error` whose message explains why; catch it to go on with other work.
- Combine several calls in one run and return only the fields you need. Results and `console.log`
  output are bounded.
- There is no network, filesystem, import or timer access.
