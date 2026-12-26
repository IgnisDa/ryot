---
kind: breaking
audience: admins
action: before-upgrade
---

If Ryot connects to services on your [private network](https://docs.ryot.io/self-hosting/configuration.html#private-network-access),
allow their addresses in `SERVER_EGRESS_ALLOWED_NETWORKS` so integrations and notifications keep working.
For [email](https://docs.ryot.io/self-hosting/configuration.html#smtp-delivery-settings), check that
`SERVER_SMTP_MAILBOX` is a valid sender such as `no-reply@example.com` or `Ryot <no-reply@example.com>`.
