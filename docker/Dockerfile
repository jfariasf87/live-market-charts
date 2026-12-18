# Two-stage multi-arch build (amd64 + arm64).
# Stage 1 runs on the build host ($BUILDPLATFORM) to build the web app, its AGPL source archive,
# and the bundled server + Pine child. Stage 2 only copies files onto node:24-slim so arm64
# images build without QEMU emulation and carry zero native `.node` addons.

FROM --platform=$BUILDPLATFORM node:24-slim AS builder

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0

RUN apt-get update \
  && apt-get install -y --no-install-recommends git \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable pnpm

WORKDIR /src

# Fetch locked tarballs first so dependency layers cache across source edits.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch --frozen-lockfile

COPY . .
RUN pnpm install --offline --frozen-lockfile

# `.dockerignore` excludes `.git` so local git history and worktree pointers never enter the build
# context. `tools/source-archive.ts` lists non-ignored working-tree files with `git ls-files`, so
# initialize an ephemeral repository here to produce `/app/web/source.tgz` (AGPL source offer).
RUN if [ ! -e .git ]; then git init -q; fi \
  && pnpm --filter @md/web build \
  && pnpm --filter @md/server bundle \
  && test -s apps/web/dist/source.tgz \
  && test -s apps/server/dist/server.mjs \
  && test -s apps/server/dist/pine-child.mjs \
  && test -s apps/server/dist/reset-password.mjs \
  && if find apps/server/dist apps/web/dist -name '*.node' | grep -q .; then \
       echo "Refusing image build: unexpected .node native addon in runtime output" >&2; \
       exit 1; \
     fi \
  && mkdir -p /out/data

FROM node:24-slim AS runtime

LABEL org.opencontainers.image.title="Live Market Charts" \
      org.opencontainers.image.description="Self-hosted, browser-native market dashboard for charts, drawings, Pine Script, alerts, paper trading and portfolio tracking." \
      org.opencontainers.image.licenses="GPL-3.0-only"

WORKDIR /app

ENV NODE_ENV=production \
    MD_HOST=0.0.0.0 \
    MD_PORT=8080 \
    MD_DATA_DIR=/data \
    MD_WEB_ROOT=/app/web

# Pre-create `/data` owned by `node` via COPY so no RUN instruction executes in the runtime stage
# and fresh Docker volumes initialize writable by UID 1000. `/app` remains root-owned (read-only
# to `node`) so the runtime process cannot alter its own code.
COPY --from=builder --chown=node:node /out/data /data
COPY --from=builder /src/apps/server/dist/server.mjs /app/server.mjs
COPY --from=builder /src/apps/server/dist/pine-child.mjs /app/pine-child.mjs
COPY --from=builder /src/apps/server/dist/reset-password.mjs /app/reset-password.mjs
COPY --from=builder /src/apps/web/dist /app/web
COPY --from=builder /src/LICENSE /src/NOTICE.md /app/

USER node
VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.MD_PORT || 8080) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "--disable-warning=ExperimentalWarning", "server.mjs"]
