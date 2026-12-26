# Debian with Node.js and npm, pinned for reproducible machine images.
FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

# Git/GitHub access, HTTP and JSON tools, fast search, and native build support.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bubblewrap \
        ca-certificates \
        curl \
        git \
        jq \
        ripgrep \
        procps \
        build-essential \
        python3 \
    && rm -rf /var/lib/apt/lists/*

# GitHub CLI from its own releases: Debian's is too old for current issue and PR fields.
RUN gh_version=2.108.0 \
    && curl -fsSL "https://github.com/cli/cli/releases/download/v${gh_version}/gh_${gh_version}_linux_amd64.tar.gz" -o /tmp/gh.tar.gz \
    && echo "09e70fd99387e52be0194131aafbac111d3404970ccc0a936f77654bba5f691e  /tmp/gh.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/gh.tar.gz -C /usr/local/bin --strip-components=2 "gh_${gh_version}_linux_amd64/bin/gh" \
    && rm /tmp/gh.tar.gz

# Package manager and coding agents. Versions match the supported BB providers.
RUN npm install -g \
        pnpm@12.26.0 \
        @earendil-works/pi-coding-agent@1.8.0 \
        @openai/codex@0.174.0 \
        @anthropic-ai/claude-code@2.1.337 \
    && npm cache clean --force

# Run agents as an unprivileged user with a writable home directory.
# BB installs its daemon on demand during bootstrap; it is not baked into this image.
USER node
WORKDIR /home/node
