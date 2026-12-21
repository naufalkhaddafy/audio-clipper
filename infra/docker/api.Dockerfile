# ==============================================================================
# Fastify API Server Dockerfile
# ==============================================================================
FROM node:22-alpine AS base

RUN apk add --no-cache wget tini

WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/api/package.json ./apps/api/

RUN npm install --workspace=@clipper/shared --workspace=@clipper/api --include-workspace-root

COPY packages/shared ./packages/shared
COPY apps/api ./apps/api

RUN npm run build --workspace=@clipper/shared \
    && npm run build --workspace=@clipper/api

ENV NODE_ENV=production
EXPOSE 4000

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "apps/api/dist/index.js"]
