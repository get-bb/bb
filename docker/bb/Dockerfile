# syntax=docker/dockerfile:1.7

ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-bookworm-slim AS build
ARG BB_APP_VERSION=latest
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates g++ git make python3 \
  && rm -rf /var/lib/apt/lists/*
RUN npm install --global --prefix /opt/bb \
    --allow-scripts=better-sqlite3,node-pty,@parcel/watcher \
    "bb-app@${BB_APP_VERSION}" \
  && node -e 'const root = "/opt/bb/lib/node_modules/bb-app/node_modules/"; for (const name of ["better-sqlite3", "node-pty", "@parcel/watcher"]) require(root + name);' \
  && /opt/bb/bin/bb-app --help >/dev/null \
  && npm cache clean --force

FROM node:${NODE_VERSION}-bookworm-slim AS bb
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git less openssh-client procps ripgrep tini \
  && rm -rf /var/lib/apt/lists/* \
  && groupmod --new-name bb node \
  && usermod --login bb --home /data/home --shell /bin/bash node \
  && mkdir -p /data/bb /data/home \
  && chown -R bb:bb /data
COPY --from=build /opt/bb /opt/bb
ENV PATH=/opt/bb/bin:$PATH \
  HOME=/data/home \
  BB_DATA_DIR=/data/bb \
  NODE_ENV=production
USER bb
WORKDIR /data/home
VOLUME ["/data"]
EXPOSE 38886
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e 'fetch("http://127.0.0.1:38886/health").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))'
ENTRYPOINT ["tini", "--", "bb-app"]
CMD ["--data-dir", "/data/bb", "--server-bind-host", "0.0.0.0", "--no-in-app-updates"]

FROM bb AS agents
USER root
RUN export HOME=/root \
  && npm install --global --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code @openai/codex \
  && npm cache clean --force \
  && claude --version \
  && codex --version \
  && rm -rf /root/.npm /root/.claude /root/.claude.json /root/.codex
ENV DISABLE_AUTOUPDATER=1
USER bb

FROM bb AS default
