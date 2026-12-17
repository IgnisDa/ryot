# Content reports

People can hide shared titles and report shared content to the instance administrator. On Ryot
Cloud the administrator is the Ryot team.

## Shared surfaces

| Surface                                         | Who sees it              | Controls                                               |
| ----------------------------------------------- | ------------------------ | ------------------------------------------------------ |
| Global entities from providers (`user_id` null) | Every account            | Hide for yourself, report, administrator hides for all |
| System plugins (`plugin.owner_user_id` null)    | Every installing account | Pause for yourself, report, administrator removes      |
| Entities a person created, private plugins      | Their owner only         | Delete or uninstall; never queued for review           |
| Tracker designs, backups, exports               | Files a person moves     | Outside the instance                                   |

There is no messaging, commenting or sharing between accounts, so blocking another person does not
apply. Notifications go only to channels the recipient configured. Assistant conversation reports
follow the website's Ryo report flow instead.

## Behaviour

- `hidden_entity` rows hide an entity from one account, or from every account when `user_id` is
  null. RyotQL's entity `hideable` user policy, provider search results and client page resolution
  exclude hidden entities. Writes are unaffected, so hiding never deletes saved data.
- `content_report` snapshots the subject's name and schema slug or package ID, so a report stays
  reviewable after the subject changes or is deleted. Reports keep the reporter only while their
  account exists. On Cloud the Ryot team handles reports. Self-hosted operators handle their own.
  Both retain open reports. The frequent job deletes reports 90 days after resolution or dismissal
  and increments totals by subject kind, reason and outcome in the same statement. This leaves
  hiding decisions intact. Restricted clients receive placeholders for restricted titles in
  reports and hidden lists. Reports about removed titles also omit the name and submitted details
  on these clients.
- Resolving a title report hides the title for everyone and resolves every open report about it.
  Resolving a plugin report records that the administrator acted in plugin management.
- A plugin's age suitability is a release decision separate from Media's content classification;
  see `MOBILE_RELEASE_PLAN.md`.

## Store policies

Apple's guideline 4.7.1 and Google Play's user-generated content policy ask apps that show
third-party content for filtering, in-app reporting with timely responses, and blocking where users
interact. The native apps send `x-ryot-content-restriction` so plugins withhold restricted content,
the report form names its recipient and the submitted content, and the administrator queue is the
response process.
