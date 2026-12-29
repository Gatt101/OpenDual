# OpenDual for a server: the host, the phone service and the browser service, run by compose.yaml. Build from the repository root:
#   DOCKER_BUILDKIT=1 docker build -f deploy/docker/Dockerfile -t opendual .
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS build
WORKDIR /app
COPY . .
# The browser page is built below. Its source and what builds it are not needed on a server.
RUN rm -r apps/desktop && corepack pnpm --filter @opendual/cli... --filter @opendual/companion... --filter @opendual/web... install --prod --frozen-lockfile --ignore-scripts

# The page is the same for every processor, so it is built once, on the one that builds the image.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS page
WORKDIR /app
COPY . .
RUN corepack pnpm --filter @opendual/desktop... install --frozen-lockfile --ignore-scripts && corepack pnpm --filter @opendual/desktop build:web

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
# Chromium is the bots' browser, with letters for most of the world's languages. Its sandbox comes from seccomp.json, so the one that needs root stays out.
# The last line is for the bots' own commands (see `commands` in compose.yaml).
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git chromium chromium-sandbox- fonts-liberation fonts-noto-core fonts-noto-color-emoji \
        ffmpeg python3 python3-pip unzip curl iproute2 && rm -rf /var/lib/apt/lists/*
# Codex runs the owner's ChatGPT plan as the model. The same version as deploy/vps/manage.
RUN npm install --prefix /opt/codex --no-audit --no-fund --ignore-scripts --no-save @openai/codex@0.179.0 && rm -rf /root/.npm
# An account number no server login has, so only root can read the data folder on the server.
RUN groupadd --gid 10001 opendual && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin opendual \
    && install -d -m 0700 -o opendual -g opendual /run/opendual-phone /home/opendual \
    && install -d -m 0755 -o opendual -g opendual /run/opendual-offline
COPY --from=build /app /app
# `opendual` chats and `opendual setup` chooses the model, from: docker compose exec host opendual
RUN printf '#!/bin/sh\nexec node --disable-warning=ExperimentalWarning /app/apps/cli/src/cli.ts "$@"\n' > /usr/local/bin/opendual && chmod 0755 /usr/local/bin/opendual
COPY --from=page /app/apps/desktop/dist/web /app/apps/desktop/dist/web
# Signing in from a browser: docker compose exec web opendual-web link
RUN printf '#!/bin/sh\nexec node --disable-warning=ExperimentalWarning /app/apps/web/src/main.ts "$@"\n' > /usr/local/bin/opendual-web && chmod 0755 /usr/local/bin/opendual-web
WORKDIR /app
ENV NODE_ENV=production HOME=/tmp OPENDUAL_VPS=1 \
    OPENDUAL_CODEX_PATH=/opt/codex/node_modules/.bin/codex \
    OPENDUAL_DATA_DIR=/var/lib/opendual/host \
    OPENDUAL_COMPANION_DIR=/var/lib/opendual/phone \
    OPENDUAL_COMPANION_SOCKET=/run/opendual-phone/admin.sock \
    OPENDUAL_COMPANION_BIND=127.0.0.1 \
    OPENDUAL_WEB_DIR=/var/lib/opendual/web \
    OPENDUAL_WEB_SOCKET=/tmp/opendual-web.sock
USER opendual
CMD ["node", "apps/host/src/main.ts"]
