# OAuth Client

`@ryot-io/oauth-client` is how a Ryot client signs in to a server: PKCE values, code exchange,
refresh and revocation against the server's OAuth endpoints. The kernel client and the browser
extension use it. `@ryot-io/contract/oauth` owns the client IDs, scopes, resources, endpoint paths
and the authorization URL, which the server builds too.

Every request takes the `fetch` it runs on, so a client decides how it reaches the server. A server
that refuses a grant answers `invalid_grant`, which `isRefusedGrant` recognizes; any other failure
may pass, so a client keeps its tokens.

Each client keeps what differs between them: where tokens are stored, how a sign-in page is opened,
and the state shown while signing in. A refresh token works once, so a client never refreshes twice
at the same time.
