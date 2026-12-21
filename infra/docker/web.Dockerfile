# ==============================================================================
# Next.js Frontend Dockerfile (App Router, Tailwind CSS, Wavesurfer.js)
# ==============================================================================
FROM node:22-alpine AS base

ARG NEXT_PUBLIC_API_URL=http://localhost:4000
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
ENV NEXT_TELEMETRY_DISABLED=1

WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/web/package.json ./apps/web/

RUN npm install --workspace=@clipper/shared --workspace=@clipper/web --include-workspace-root

COPY packages/shared ./packages/shared
COPY apps/web ./apps/web

RUN npm run build --workspace=@clipper/shared \
    && npm run build --workspace=@clipper/web

ENV NODE_ENV=production
EXPOSE 3000

CMD ["npm", "run", "start", "--workspace=@clipper/web"]
