# Build context: the repository root
FROM oven/bun:1.5.0-slim AS build
WORKDIR /app

# Dependencies only. This layer is reused until a package.json or bun.lock changes.
COPY package.json bun.lock ./
COPY apps/server-rs/package.json apps/server-rs/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN bun install --frozen-lockfile

# Both addresses become part of the files. Without them, every player's browser would look for the game on localhost.
ARG NEXT_PUBLIC_API_BASE_URL
ARG NEXT_PUBLIC_GAME_SERVER_URL
RUN : "${NEXT_PUBLIC_API_BASE_URL:?set this build argument}" "${NEXT_PUBLIC_GAME_SERVER_URL:?set this build argument}"

COPY packages/shared packages/shared
COPY apps/web apps/web
RUN bun run build:web

# The site and its server need no packages. The folders match the repository, so its start commands work here too.
FROM oven/bun:1.5.0-alpine
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/apps/web/package.json apps/web/
COPY --from=build /app/apps/web/scripts/serve.ts apps/web/scripts/
COPY --from=build /app/apps/web/out apps/web/out
USER bun
EXPOSE 3000
CMD ["bun", "apps/web/scripts/serve.ts"]
