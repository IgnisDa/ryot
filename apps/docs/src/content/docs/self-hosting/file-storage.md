---
title: File storage
description: Choose where Ryot keeps uploaded images, videos and backups, on a local volume or in S3-compatible storage.
---

Ryot keeps the files people upload, such as images, videos and backups. You can keep them on a
Docker volume on your server, or in cloud storage that works like Amazon S3, such as Amazon S3
itself, Cloudflare R2 or MinIO. Ryot uses S3 storage once all its settings are filled in, and the
volume otherwise.

## Two kinds of files

| Kind      | Where it lives                                                 | What to do                                                    |
| --------- | -------------------------------------------------------------- | ------------------------------------------------------------- |
| Permanent | `/home/ryot/storage`, or your S3 bucket when S3 is configured. | Keep it on a persistent volume or in S3, and back it up.      |
| Temporary | `/home/ryot/work`, always on local disk.                       | Do not persist it. Give it enough free space for big imports. |

Temporary files are things Ryot is still working on, such as imports and backups. Ryot cleans them
up on its own.

## Keep files on a local volume

If you do not configure S3, mount a persistent volume at `/home/ryot/storage`. The
[installation guide](/getting-started/installation) already does this:

```yaml title="docker-compose.yml"
services:
  ryot:
    volumes:
      - ryot_storage:/home/ryot/storage

volumes:
  ryot_storage:
```

- Back up the `ryot_storage` volume along with your database. See
  [Back up and restore](/self-hosting/backups#whole-server-backups).
- Keep the volume when you replace or upgrade the container.
- Do not mount `/home/ryot/work`.
- The volume must be writable by Ryot's user, UID/GID 1001.

:::caution
Without S3 and without a persistent volume, your uploaded files are lost when the container is
replaced.
:::

## S3-compatible storage

Set these variables to store permanent files in a bucket:

| Variable                            | Value                                                     |
| ----------------------------------- | --------------------------------------------------------- |
| `FILE_STORAGE_S3_URL`               | Your provider's S3 endpoint.                              |
| `FILE_STORAGE_S3_BUCKET_NAME`       | The bucket name.                                          |
| `FILE_STORAGE_S3_ACCESS_KEY_ID`     | An access key with read and write access to the bucket.   |
| `FILE_STORAGE_S3_SECRET_ACCESS_KEY` | The matching secret key.                                  |
| `FILE_STORAGE_S3_REGION`            | Optional. The bucket's region, if your provider uses one. |

Set all four required values. If one is missing, Ryot quietly uses the local volume instead, so
check your settings if files show up in `/home/ryot/storage`.

With S3 configured, you no longer need the `/home/ryot/storage` volume. Temporary files still use
`/home/ryot/work`.

### Example: Cloudflare R2

Create a bucket and an API token with read and write access, then set:

```sh
FILE_STORAGE_S3_URL=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
FILE_STORAGE_S3_BUCKET_NAME=ryot-storage
FILE_STORAGE_S3_ACCESS_KEY_ID=your-access-key-id
FILE_STORAGE_S3_SECRET_ACCESS_KEY=your-secret-access-key
FILE_STORAGE_S3_REGION=auto
```

Uploads always go through Ryot, so the bucket needs no extra rules for them.

## Upload limits

- Each uploaded file can be up to 50 MB.
- A ZIP file for Ryot to read, such as a backup you're restoring, can be up to 1,088 MB.
- Unfinished uploads and temporary files are cleaned up every few minutes.

## Per-user storage quota

Each person can keep up to 10 GB of files by default. Set `FILE_STORAGE_USER_QUOTA_MIB` to change
this, in MB, or to `0` for no limit. An upload that would go over the limit is refused.

Files Ryot is still working on, such as imports and backups being restored, have a separate limit of
2,176 MB per person, which frees up as Ryot finishes with them. Each person can have up to 20
uploads going at once.

## If something goes wrong

**Uploads fail behind a reverse proxy.**
Raise the proxy's upload size limit. See [Reverse proxies](/self-hosting/deployment#reverse-proxies).

**Images disappeared after an update.**
The container was replaced without a persistent volume at
`/home/ryot/storage`. Restore the files from your backup and add the volume.
