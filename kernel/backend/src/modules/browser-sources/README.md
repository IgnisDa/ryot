# Browser Sources

The HTTP interface a connected browser uses. The browser extension is a generic event source: it
observes pages and sends what it observed, and the plugin that declared a `browser` integration
provider interprets it here. This module owns page recognition and the `/browser` routes; the
integrations module owns the integrations, their excluded sites and delivery admission.

| Endpoint                                        | Purpose                                                      |
| ----------------------------------------------- | ------------------------------------------------------------ |
| `GET /browser/configuration`                    | The caller's browser integrations and what each one observes |
| `GET /browser/messages/:locale`                 | The caller's plugin message catalogs, which name them        |
| `POST /browser/integrations/:id/recognize`      | What a page shows, according to the integration's plugin     |
| `POST /browser/integrations/:id/deliveries`     | Observations for the integration's next run                  |
| `POST /browser/integrations/:id/excluded-sites` | Stops or resumes observing one site                          |

## Access

`BrowserAccess` accepts only the browser extension's OAuth client with the `/api/browser` audience
(see the [auth README](../accounts/auth/README.md#browser-extension-client)). It refuses API keys,
browser sessions, demo accounts, and accounts with an active lifecycle operation. An integration is
found only for its owner, and only while it is a browser integration that is not being removed; a
`404` tells a browser to load its configuration again.

Every browser provider needs Pro (`integrationProviderEntitlement` in `@ryot-io/contract`), whichever
plugin declares it. Signing in does not: without Pro the configuration answers each integration as
blocked with `entitlement-required`, and recognition is refused.

## Privacy

Browsers cut a page down to the declared address detail and page facts before storing it. The server
applies the same functions (`@ryot-io/contract/modules/browser-sources/pages`) again, so a plugin
never receives more than its reviewed declaration. A provider that recognizes pages receives page
facts only then: its deliveries carry the page's address and the `subject` recognition returned.

## Recognition

`recognize` names an operation script of the provider's own revision. It runs in the interactive lane
as the integration's owner with the integration as its scope. Its changes are ignored, and a failed
run answers `PageRecognitionFailed` without the script's details. The label it returns is stamped with
the plugin's namespace; the subject is returned unread.

## Deliveries

A delivery needs an `Idempotency-Key` and becomes one run through the same admission as a webhook, so
a browser that did not see the response repeats the same key and body and gets the first run. A
delivery to a disabled integration is recorded as a failed run, as for a webhook.
