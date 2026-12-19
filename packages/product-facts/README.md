# Product facts

Facts about Ryot that the website and the documentation both state, kept in one place so they can't
disagree. Text is English, like the website and the docs. Documentation paths are site-relative.

- `sources` lists the Media search sources, the import sources, the integrations (with the service
  each belongs to and whether it needs Ryot Pro) and the notification channels. They mirror the Media
  and Fitness plugins' import sources and integration providers and the contract's
  `NotificationChannelKind`; update this list when those change.
- `pro` groups what Ryot Pro adds. Each feature is a list of parts: plain text, a documentation link,
  or a control name. Every row matches an entitlement check in the kernel or a plugin; the Pro
  integrations come from `sources`.
- `install` is the Docker Compose file from the install guide.
