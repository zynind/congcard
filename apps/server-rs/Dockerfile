# Build context: apps/server-rs
FROM rust:1-alpine AS build
WORKDIR /app
# The runtime image has no C library, so the binary must be static.
ENV RUSTFLAGS="-C target-feature=+crt-static"

# Dependencies only. This layer is reused until Cargo.toml or Cargo.lock changes.
COPY Cargo.toml Cargo.lock ./
RUN mkdir src parity \
    && touch src/lib.rs parity/oracle.rs \
    && echo 'fn main() {}' > src/main.rs \
    && cargo build --release --locked -j 4

COPY src src
# Copied files keep their old timestamps, and Cargo would take the placeholders for the newer source.
RUN touch src/lib.rs src/main.rs && cargo build --release --locked -j 4

FROM scratch
COPY --from=build /app/target/release/congcard-server /congcard-server
ENV NODE_ENV=production
USER 65532:65532
EXPOSE 2567
ENTRYPOINT ["/congcard-server"]
