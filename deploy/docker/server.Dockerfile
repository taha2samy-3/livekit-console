# syntax=docker/dockerfile:1
# One image, three roles (ROLE=api | jobs | migrate). Build from the repository root:
#   docker build -f deploy/docker/server.Dockerfile -t livekit-console-server .
FROM node:24.22.0-alpine AS build
RUN corepack enable && corepack prepare pnpm@10.34.7 --activate
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @lkc/server...
COPY packages/shared packages/shared
COPY apps/server apps/server
RUN pnpm --filter @lkc/shared build && pnpm --filter @lkc/server build \
 && pnpm --filter @lkc/server deploy --prod --legacy /out

FROM node:24.22.0-alpine
ENV NODE_ENV=production
# Set by the release workflow; reported as service.version in self-telemetry.
ARG VERSION=0.0.0-dev
ENV npm_package_version=$VERSION
LABEL org.opencontainers.image.version=$VERSION
WORKDIR /app
COPY --from=build --chown=node:node /out /app
# Non-root, no shell needed at runtime, read-only root filesystem friendly (nothing writes to /app).
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
