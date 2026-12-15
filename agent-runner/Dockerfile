# The container Claude works in, and the one of its egress proxy (egress.mjs), its only way
# out. It holds no secret: the account's token arrives through an env file when a session
# starts. Every version is pinned.
FROM oven/bun:1.4.4-debian AS bun

FROM node:22.14.0-bookworm-slim
ARG CLAUDE_CODE_VERSION=2.1.316
# git for Claude's commits; ca-certificates for the npm registry and the Claude API; ffmpeg
# for the videos people attach (the runner takes stills from them, Claude converts them)
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates ffmpeg \
 && rm -rf /var/lib/apt/lists/*
# The game repos build with bun, like their preview-deploy.yml on GitHub
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s /usr/local/bin/bun /usr/local/bin/bunx && bun --version
# The platform package carries the native binary; no install script runs
ARG TARGETARCH
RUN p=$([ "$TARGETARCH" = arm64 ] && echo arm64 || echo x64) \
 && npm install -g --ignore-scripts "@anthropic-ai/claude-code-linux-${p}@${CLAUDE_CODE_VERSION}" \
 && ln -s /usr/local/lib/node_modules/@anthropic-ai/claude-code-linux-${p}/claude /usr/local/bin/claude \
 && claude --version \
 && rm -rf /root/.npm
# A browser, so Claude can play the game and look at it itself (play.mjs, the `play`
# command): Debian's Chromium (kept up to date by Debian's security updates, for arm64 and
# x64), the fonts pages fall back to, and Playwright to drive it. No browser download:
# playwright-core uses this Chromium.
ARG PLAYWRIGHT_CORE_VERSION=1.65.1
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-dejavu-core fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/* \
 && chromium --version
RUN mkdir -p /opt/bgp-agent \
 && cd /opt/bgp-agent \
 && npm install --no-save --ignore-scripts --no-audit --no-fund "playwright-core@${PLAYWRIGHT_CORE_VERSION}" \
 && rm -rf /root/.npm
ENV CHROMIUM_PATH=/usr/bin/chromium
COPY play.mjs /opt/bgp-agent/play.mjs
RUN chmod 755 /opt/bgp-agent/play.mjs && ln -s /opt/bgp-agent/play.mjs /usr/local/bin/play
COPY egress.mjs /opt/bgp-agent/egress.mjs
# The console's tools for Ruben, started by Claude Code inside the container
COPY console-mcp.mjs /opt/bgp-agent/console-mcp.mjs
