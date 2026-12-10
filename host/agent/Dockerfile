# The Stavka host agent: one bundled Node program, no shell access for callers.
#
# Build context is the repository root:
#   podman build -f host/agent/Dockerfile -t localhost/stavka/host-agent:latest .
FROM docker.io/library/node:22-bookworm-slim AS build
WORKDIR /repo
RUN npm install --global pnpm@11.18.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/host-api packages/host-api
COPY host/agent host/agent
RUN pnpm install --frozen-lockfile --filter @stavka/host-agent...
RUN pnpm --filter @stavka/host-agent bundle

FROM docker.io/library/node:22-bookworm-slim
ENV NODE_ENV=production
COPY --from=build /repo/host/agent/dist/host-agent.mjs /opt/stavka/host-agent.mjs
RUN printf '#!/bin/sh\nexec node /opt/stavka/host-agent.mjs "$@"\n' > /usr/local/bin/host-agent \
 && chmod 0755 /usr/local/bin/host-agent
VOLUME ["/data"]
EXPOSE 8787
ENTRYPOINT ["/usr/local/bin/host-agent"]
CMD ["serve"]
