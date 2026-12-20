# Product facts

Facts about Ryot that the website and the documentation both state, kept in one place so they can't
disagree. Text is English, like the website and the docs. Documentation paths are site-relative.

- `sources` lists the Media search sources, import sources, integrations and notification channels.
  The import and integration catalog is a checked-in snapshot of the shipped manifests and the
  docs' publication decisions. The website reads the snapshot as data.
- `pro` groups what Ryot Pro adds. Each feature is a list of parts: plain text, a documentation link,
  or a control name. Every row matches an entitlement check in the kernel or a plugin; the Pro
  integrations come from `sources`.
- `install` is the Docker Compose file from the install guide.
