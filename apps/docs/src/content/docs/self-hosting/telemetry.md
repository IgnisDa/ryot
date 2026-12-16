---
title: Telemetry
description: What anonymous usage analytics Ryot collects and how to turn them off.
---

Ryot sends anonymous information about how it's used to the Ryot project, which helps decide what
to improve. It never includes your name, email address or the things you track. The project
collects it with its own copy of [Umami](https://umami.is), an open-source analytics tool.

## What is collected

While you are signed in, the Ryot app sends:

- **Page views:** the kind of screen you open, such as `/settings/backups`. A title's page is
  reported as a title page, never as the title itself.
- **A few actions:** creating a backup, starting an import, and creating or updating an
  integration. Imports and integrations include the name of the service, such as `trakt`.
- **Basic device details:** screen size, language, browser and operating system.
- **A random account number**, so visits from your phone and computer count as one person. It
  can't be turned back into your name or email address.

Nothing is sent before you sign in. The [source code](https://github.com/IgnisDa/ryot/tree/main/kernel/client/src/modules/analytics)
shows exactly what is sent.

## Turn telemetry off

Set this variable on the `ryot` service and restart Ryot:

```bash
DISABLE_TELEMETRY=true
```

Nothing is sent after that.

## Use your own Umami

To send this information to your own copy of Umami instead, set:

| Variable                    | Value                                  |
| --------------------------- | -------------------------------------- |
| `FRONTEND_UMAMI_HOST_URL`   | The address of your Umami instance.    |
| `FRONTEND_UMAMI_WEBSITE_ID` | The website ID Umami created for Ryot. |

Analytics are only active when both values are set and `DISABLE_TELEMETRY` is not `true`.
