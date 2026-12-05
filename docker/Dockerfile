# syntax=docker/dockerfile:1.7
# ------------------------------------------------------------------
# Vault Server – single container: API + realtime sync + web UI on :5141
# ------------------------------------------------------------------
# Size (2.24): the runtime stage is plain Debian bookworm-slim plus the Node binary and npm of the same Node image
# (no yarn, corepack or C headers), and Chromium without the GPU drivers it never uses headless (Mesa, LLVM, Z3),
# the icon theme, systemd and the Vulkan debug layers. Layers go from rarely to often changed, so an update of the
# app only rebuilds/pulls the last few MB. Details and the reasons: docs/DEVELOPMENT.md, "Image-Größe".
ARG NODE_IMAGE=node:24-bookworm-slim

FROM ${NODE_IMAGE} AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages ./packages
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build

# Runtime dependencies that are not bundled (native addons / browser driver / file watcher; sherpa-onnx: built-in speech of the live mode;
# katex: styles and fonts of formulas in HTML/PDF exports, read at run time – its JS is in the bundle).
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm init -y >/dev/null \
 && npm install --omit=dev --no-audit --no-fund @node-rs/argon2@2.2.1 playwright-core@1.63.0 chokidar@5.0.0 sharp@0.35.5 sherpa-onnx-node@1.13.8 katex@0.19.0

FROM ${NODE_IMAGE} AS node

FROM debian:bookworm-slim
ARG VERSION=1.0.0
LABEL org.opencontainers.image.title="Vault Server" \
      org.opencontainers.image.description="Self-hosted Markdown-Vaults mit Echtzeit-Zusammenarbeit (Obsidian-kompatibel)" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.licenses="UNLICENSED"
# Chromium for PDF export, fonts for proper rendering of umlauts and emoji, bsdtar (libarchive) for vault import,
# ca-certificates for npm (Claude Code CLI) and uv (MCP servers), Tesseract with German and English for the text in
# pictures of the search (2.30, D; another language: add tesseract-ocr-<code>).
# Chromium's packages pull a desktop stack that headless printing never loads; removed in the same layer (else the
# bytes stay in the image): Mesa's GPU drivers with LLVM and Z3 (headless renders with its own SwiftShader – WebGL
# works without them), the Adwaita icons (GTK is not used headless), systemd and its D-Bus session glue (no init in
# the container), the Vulkan validation layer and mock driver (debug only). --force-depends keeps the rest installed;
# nothing runs apt at runtime.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates chromium fonts-dejavu-core fonts-noto-color-emoji tini libarchive-tools tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng \
 && unused="$(dpkg-query -W -f '${Package}\n' libgl1-mesa-dri 'libllvm*' 'libz3-*' adwaita-icon-theme systemd systemd-sysv libpam-systemd dbus-user-session libsystemd-shared 2>/dev/null \
      | while read -r p; do dpkg -s "$p" >/dev/null 2>&1 && echo "$p"; done)" \
 && if [ -n "$unused" ]; then DEBIAN_FRONTEND=noninteractive dpkg --purge --force-depends $unused; fi \
 && rm -f /usr/lib/chromium/libVkLayer_khronos_validation.so* /usr/lib/chromium/libVkICD_mock_icd.so* \
 && rm -rf /var/lib/apt/lists/* /var/cache/apt/*.bin /var/cache/debconf/*-old /var/log/apt /var/log/dpkg.log \
 && groupadd --gid 1000 node \
 && useradd --uid 1000 --gid node --shell /bin/bash --create-home node
# Node and npm from the Node image (npm installs the Claude Code CLI into /data at runtime, npx runs MCP servers).
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && rm -rf /usr/local/lib/node_modules/npm/docs /usr/local/lib/node_modules/npm/man \
 && node --version && npm --version \
 && rm -rf /tmp/node-compile-cache /root/.npm
WORKDIR /app
ENV NODE_ENV=production \
    PORT=5141 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    WEB_DIR=/app/web \
    CHROMIUM_PATH=/usr/bin/chromium
# uv/uvx for local MCP servers written in Python (2.14; npx comes with Node). Python itself is fetched by uv on
# first use into the server's own folder under /data/mcp/<id>/.
COPY --from=ghcr.io/astral-sh/uv:0.9.5 /uv /uvx /usr/local/bin/
COPY --from=deps /app/node_modules ./node_modules
COPY docker/entrypoint.sh /app/entrypoint.sh
RUN printf '{ "type": "module" }\n' > package.json \
 && chmod 755 /app/entrypoint.sh \
 && mkdir -p /data && chown node:node /data
COPY --from=build /src/apps/web/dist ./web
COPY --from=build /src/apps/server/dist/math-worker.js /src/apps/server/dist/preview-worker.js /src/apps/server/dist/bases-worker.js /src/apps/server/dist/export-worker.js /src/apps/server/dist/server.js ./
# Starts as root to fix /data ownership (PUID/PGID), then runs the server unprivileged (see entrypoint.sh).
VOLUME ["/data"]
EXPOSE 5141
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||5141)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--", "/app/entrypoint.sh"]
