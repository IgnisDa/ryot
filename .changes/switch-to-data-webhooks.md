---
kind: breaking
action: after-upgrade
---

If you used Generic JSON in v10, recreate each integration as a
[Data webhook](https://docs.ryot.io/importing/data-json.html#send-a-webhook). Update your scripts
to use the new webhook URL and send data in the v11 format.
