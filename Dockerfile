FROM node:24-bookworm-slim AS dependencies
WORKDIR /srv/daiboon
COPY package.json package-lock.json ./
COPY web/package.json ./web/

FROM dependencies AS web-build
RUN npm ci --include=dev
COPY web ./web
COPY worker/client.ts ./worker/client.ts
RUN npm run build

FROM dependencies AS production-dependencies
RUN npm ci --omit=dev --ignore-scripts

FROM node:24-bookworm-slim AS web
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
WORKDIR /srv/daiboon
COPY --from=production-dependencies /srv/daiboon/node_modules ./node_modules
COPY package.json ./
COPY --from=web-build /srv/daiboon/web/build ./web/build
COPY scripts/staging.mjs ./scripts/
COPY worker/client.ts ./worker/
USER node
EXPOSE 3000
CMD ["node", "scripts/staging.mjs"]

FROM node:24-bookworm-slim AS worker
ENV NODE_ENV=production
WORKDIR /srv/daiboon
COPY --from=production-dependencies /srv/daiboon/node_modules ./node_modules
COPY package.json ./
COPY worker/client.ts worker/main.ts ./worker/
USER node
CMD ["node", "worker/main.ts"]

FROM node:24-bookworm-slim AS anvil-build
WORKDIR /srv/contracts
COPY contracts/package.json contracts/package-lock.json ./
RUN npm ci --ignore-scripts \
    && arch="$(node -p '({x64:"amd64",arm64:"arm64"})[process.arch]')" \
    && install -D -m 755 "node_modules/@foundry-rs/anvil-linux-${arch}/bin/anvil" /out/anvil

FROM python:3.12-slim-bookworm AS execution
ENV NODE_ENV=production DAIBOON_V14_DATA_DIR=/state/v14 DAIBOON_V14_ANVIL=/usr/local/bin/anvil
WORKDIR /srv/daiboon
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=dependencies /usr/local/bin/node /usr/local/bin/node
COPY --from=anvil-build /out/anvil /usr/local/bin/anvil
COPY scripts/execution-service.mjs ./scripts/
COPY runtime-v14 ./runtime-v14
COPY operator-desk ./operator-desk
COPY commissioning-runtime ./commissioning-runtime
RUN useradd --uid 1000 --create-home daiboon && install -d -o daiboon -g daiboon /state
USER daiboon
VOLUME ["/state"]
CMD ["node", "scripts/execution-service.mjs"]
