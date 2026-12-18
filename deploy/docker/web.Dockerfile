# syntax=docker/dockerfile:1
#   docker build -f deploy/docker/web.Dockerfile -t livekit-console-web .
FROM node:24.22.0-alpine AS build
RUN corepack enable && corepack prepare pnpm@10.34.7 --activate
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @lkc/web...
COPY packages/shared packages/shared
COPY apps/web apps/web
COPY deploy/docker deploy/docker
RUN pnpm --filter @lkc/shared build && pnpm --filter @lkc/web exec vite build \
 && node deploy/docker/render-nginx.mjs apps/web/dist/index.html deploy/docker/security-headers.conf /security-headers.conf

FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
COPY --from=build /security-headers.conf /etc/nginx/security-headers.conf
COPY deploy/docker/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 8080
