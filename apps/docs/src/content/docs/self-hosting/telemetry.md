---
title: Telemetry
description: What anonymous usage analytics Ryot collects and how to turn them off.
---

The official Ryot image reports anonymous usage analytics to a self-hosted
[Umami](https://umami.is) instance run by the Ryot project. Usage analytics help decide what to
improve. They never include your name, email address or the things you track.

## What is collected

While you are signed in, the Ryot app sends:

- **Page views:** the kind of screen you open, such as `/settings/backups`. Identifiers in the
  address are replaced, so a title page is reported as `/e/$entityId`, never with the title's ID.
- **A few actions:** creating a backup, starting an import, and creating or updating an
  integration. Imports and integrations include the name of the service, such as `trakt`.
- **Basic device details:** screen size, language, and the browser and operating system Umami
  reads from the request.
- **An opaque account ID**, so visits from your phone and computer count as one person. It cannot
  be turned back into your name or email address.

Nothing is sent before you sign in. The [source code](https://github.com/IgnisDa/ryot/tree/main/kernel/client/src/modules/analytics)
shows exactly what is sent.

## Turn telemetry off

Set this variable on the `ryot` service and restart Ryot:

```bash
DISABLE_TELEMETRY=true
```

Ryot then stops giving the app any analytics settings, so nothing is reported.

## Use your own Umami instance

To send analytics to your own Umami instance instead, set:

| Variable                    | Value                                  |
| --------------------------- | -------------------------------------- |
| `FRONTEND_UMAMI_HOST_URL`   | The address of your Umami instance.    |
| `FRONTEND_UMAMI_WEBSITE_ID` | The website ID Umami created for Ryot. |

Analytics are only active when both values are set and `DISABLE_TELEMETRY` is not `true`.
