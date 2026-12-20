<script setup>
import variables from "./variables";
</script>

# Deployment

The easiest way to deploy Ryot is using [docker compose](./index.md#installation). Here
is a non-exhaustive set of guides to deploy Ryot to alternative platforms.

## Reverse proxies

Ryot does not require `FRONTEND_URL` for proxy form submissions. Configure your
reverse proxy to forward the public `Host` header and `X-Forwarded-Proto`. The
bundled Caddy proxy trusts upstream proxies on loopback and private networks by
default. For a public proxy, set `CADDY_TRUSTED_PROXIES` to a space-separated
replacement list of trusted proxy IPs or CIDRs, for example
`private_ranges 203.0.113.10/32`. Trusted proxies must overwrite client-supplied
forwarding headers. Use narrow trusted ranges on shared or untrusted networks.

## Railway

1. Click on "+ New Project" on your dashboard and select "Empty project".
2. Once the project is created click on "+ New" and select "Database" and then
  "Add PostgreSQL".
3. Click on "+ New" again and select "Docker Image". Type `ignisda/ryot` and hit Enter.
4. Click on the newly created service and go to the "Variables" section. Click on
  "New Variable" and then "Add Reference". Click on "Add".
5. Go to the "Settings" tab and then click on "Generate Domain".
6. Optionally, you can set the [health-check](https://docs.railway.app/deploy/healthchecks)
  path to `/health`.

## Dokku

This is a script that automatically sets up a Ryot server using the docker image uploaded
to Ghcr and creates a [Dokku](https://dokku.com) app. The script assumes you have a global
domain set-up (i.e. the file `/home/dokku/VHOST` exists). It needs to be run with `sudo`
privileges.

Re-running it updates the running server to the latest version.

```bash
#!/usr/bin/env bash

set -euo pipefail

if [ "$EUID" -ne 0 ]
  then echo "Please run as root"
  exit
fi

IMAGE_NAME="ignisda/ryot"
APPNAME=""

read -rp "Enter the name of the app: " APPNAME

# check if app name is empty
if [ -z "$APPNAME" ]; then
    echo "App name empty. Using default name: ryot"
    APPNAME="ryot"
fi

# pull the latest image
docker rmi -f "$IMAGE_NAME" || true
docker pull "$IMAGE_NAME:latest"
image_sha="$(docker inspect --format={{ '"{{index .RepoDigests 0}}"' }} $IMAGE_NAME)"
echo "Calculated image sha: $image_sha"

if dokku apps:exists $APPNAME; then
    dokku git:from-image $APPNAME $image_sha || echo "Already on latest"
    exit 0
fi

dokku apps:create "$APPNAME"
dokku postgres:create "$APPNAME-service"
dokku postgres:link "$APPNAME-service" "$APPNAME"

# check if required dokku plugin exists
if ! dokku plugin:list | grep letsencrypt; then
    dokku plugin:install https://github.com/dokku/dokku-letsencrypt.git
fi

dokku domains:add $APPNAME $APPNAME."$(cat /home/dokku/VHOST)"
dokku letsencrypt:enable "$APPNAME"
dokku git:from-image "$APPNAME" "$image_sha"
```

## Fly

The demo Ryot instance is deployed to [Fly](https://fly.io). The following steps
are required to deploy to Fly.

1. Create a new postgres database for Ryot.
   ```bash
   flyctl postgres create ryot-db
   ```

2. Copy the <a :href="`${variables.filePath}/ci/fly.toml`" target="_blank">fly.toml</a>
   file from this repository to your own repository. You **WILL** have to change the `app` key
   to a unique name. Deploy it using the below command.
   ```bash
   flyctl launch
   ```
3. Connect the database.
   ```bash
   fly postgres attach --app ryot ryot-db
   ```

4. Optionally you can configure the instance using `fly secrets set`.
   ```bash
   fly secrets set FILE_STORAGE_S3_URL='https://play.min.io:9000'
   ```

## Kubernetes (Helm)

A Helm chart is published to GitHub Container Registry as an OCI artifact
(requires Helm 3.8+). It deploys the Ryot container with an optional bundled
PostgreSQL database, and supports bringing your own database instead.

```bash
helm install ryot oci://ghcr.io/ignisda/charts/ryot \
  --set secret.adminAccessToken.value="$(openssl rand -hex 16)" \
  --set postgres.auth.password="$(openssl rand -hex 16)" \
  --set config.frontendUrl="https://ryot.your-domain.com"
```

See the chart's
<a :href="`${variables.filePath}/ci/helm/ryot/README.md`" target="_blank">README</a>
for details on database modes, ingress and secrets, and
<a :href="`${variables.filePath}/ci/helm/ryot/VALUES.md`" target="_blank">VALUES.md</a>
for the full list of configurable values.

## Cosmos

[![Static Badge](https://img.shields.io/badge/Cosmos-Install%20Server-violet)](https://cosmos-cloud.io/proxy#cosmos-ui/market-listing/cosmos-cloud/Ryot)

You can install `ryot` from the Cosmos marketplace using this link: [Install
Ryot](https://cosmos-cloud.io/proxy#cosmos-ui/market-listing/cosmos-cloud/Ryot)
or by searching for `Ryot` in the marketplace.

Review the installation summary and click install to proceed. The database and
credentials will be automatically created for you, but make sure you are happy
with the URL chosen.

The instance will be available under your newly created URL via HTTPS if it
is enabled. You can then proceed with creating your first user via the web
interface's registration page.

## Cloudzy

[![Deploy Ryot on Cloudzy](https://design.cloudzy.com/logo/cloudzy-light-marketplace-badge-147x32.svg)](https://cloudzy.com/marketplace/ryot/)

Deploy Ryot on a Cloudzy VPS using the one-click installer. Cloudzy provides a preconfigured Ryot self-hosted tracker on Ubuntu Server 24.04 LTS using Docker Compose, so you can get started without setting up the server manually.

See the [Ryot one-click deployment page on the Cloudzy Marketplace](https://cloudzy.com/marketplace/ryot/) for Docker management commands, configuration files, and Cloudzy-specific installation paths.

## Pethost

[Pethost](https://pethost.dev) has a one-click template for Ryot:
[Deploy Ryot on Pethost](https://pethost.dev/templates/ryot/).

The template starts Ryot and PostgreSQL, generates `SERVER_ADMIN_ACCESS_TOKEN` and the
database password, sets `FRONTEND_URL`, and serves Ryot over HTTPS at an address under your
account's domain.

Open the address and create your first user via the web interface's registration page. For
a private instance, then add `USERS_ALLOW_REGISTRATION=false` to the project's `.env`, which
the template's compose file passes to the `ryot` service, and deploy again to stop new
sign-ups.

The database's volume is kept across deploys and is part of the nightly backups. To deploy
the [docker compose](./index.md#installation) file from a terminal instead, see the
[step-by-step guide](https://pethost.dev/blog/self-host-ryot/).

## Weeny Cloud

[![Deploy Ryot on Weeny Cloud](https://weeny.cloud/deploy-on-weeny-cloud.svg)](https://weeny.cloud/deploy/ryot)

The deployment starts Ryot and PostgreSQL on a private HTTPS address. Open it to create the first user. See the [deployment guide](https://weeny.cloud/recipes/ryot) for registration and database backups.

## ZopDay

[![Deploy Ryot on ZopDay](https://zop.dev/deploytozopday-inkhard.svg)](https://zop.dev/zopday/app/deploy?image=ignisda/ryot&port=8000&name=ryot&utm_source=github&utm_medium=one_click&utm_content=ryot)

[ZopDay](https://zop.dev/zopday) opens a deploy screen for the `ignisda/ryot` image with port
`8000` already set. Choose ZopCloud to have it run fully managed, or connect your own AWS,
GCP or Azure account and ZopDay deploys it there instead.

If you deploy to your own cloud account, create a PostgreSQL database from ZopDay in that
account. If you deploy to ZopCloud, which needs no cloud account, use a PostgreSQL database
that you provide and that the deployment can reach. Set `DATABASE_URL` to its connection
string, then set `SERVER_ADMIN_ACCESS_TOKEN` to a long random string before deploying. Open
the address and create your first user via the web interface's registration page.

## Simafri

[Simafri](https://www.simafri.com) has a [step-by-step
guide](https://www.simafri.com/en/guides/self-host-ryot/) for running Ryot on its managed
VPS with its own variant of the [docker compose](./index.md#installation) file: the
`ignisda/ryot` image pinned to a release, PostgreSQL 18 with its own user and password,
port `8000` published on `127.0.0.1`, and Caddy in front of it for HTTPS. The database password and
`SERVER_ADMIN_ACCESS_TOKEN` are generated into a `.env` file readable by root only.

The guide then walks through creating the first user, who becomes the administrator,
adding `USERS_ALLOW_REGISTRATION=false` to the `ryot` service's `environment` and
recreating it, and inviting other users from the users settings page. It also covers the
TMDB and Twitch credentials, `pg_dump` backups and upgrades. You keep root access to the
server, while Simafri handles its system updates, monitoring and encrypted nightly backups
kept off the machine.

## NoctHost

You can deploy Ryot on a self-managed Ubuntu 24.04 VPS using the [NoctHost one-click Ryot recipe](https://nocthost.com/apps/ryot).

The first-boot recipe installs Docker Compose with the official `ghcr.io/ignisda/ryot:v10.6.0` image and PostgreSQL 17 on a private Docker network, generates a random `SERVER_ADMIN_ACCESS_TOKEN` in `/root/ryot-admin.txt`, and binds Ryot to `127.0.0.1:8000` for private first sign-in over SSH before you configure your domain (`FRONTEND_URL`) and HTTPS reverse proxy.
