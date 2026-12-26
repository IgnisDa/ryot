---
kind: breaking
audience: admins
action: before-upgrade
---

Email is no longer sent from or to a malformed address. If you set `SERVER_SMTP_MAILBOX`, make sure it is a plain address or a name followed by the address in angle brackets, such as `Ryot <no-reply@example.com>`. See [configuration](https://docs.ryot.io/self-hosting/configuration).
