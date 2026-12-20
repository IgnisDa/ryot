# Instance Contract

`@ryot-io/instance-contract` defines the HTTP interface shared by the website and a Ryot
instance. The website uses the account admin client to provision users, reset passwords, and
set account access. The full Ryot API extends the same account admin group with its other
instance-admin operations. The website's Pro-key verification endpoint and the instance that
calls it share the response schema here.

For enrollment, the calling service saves a `provisioning.requestId` and sends it with its stable
`provisioning.ownerId`. The instance admin principal can replay the same request and receive the
same user ID while the account is available. A changed owner or input is rejected. Setting
`disposition` to `cancel` on `revokeProvisioning` disables an existing account for that request
or records a cancellation receipt when enrollment has yet to commit. This receipt has no user ID
and prevents delay or retry of the original request from creating an account. `suspend` disables
an existing account and allows a request that has yet to commit to proceed later. A retiring
account returns `user-unavailable` until its lifecycle operation settles. A completed deletion
or a cancellation receipt lets the owner enroll again with a new request ID.

The package contains wire schemas and the typed HTTP client. It depends on Effect and can build
without kernel code, message catalogs, or the full application contract.
