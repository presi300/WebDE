# Builds the .deb of WebDE, for one distribution at a time. From the top of the project:
#   docker build -f contrib/debian/Dockerfile --build-arg BASE=debian:trixie -o dist .
# leaves dist/webde-VERSION-debian13-ARCH.deb. BASE=ubuntu:26.04 for Ubuntu's.
#
# One per distribution, because each has an FFmpeg of its own and the binary only runs with the
# one it was built with. Built inside the distribution, so its libraries' packages are the ones
# the .deb depends on (package.sh works them out).
ARG BASE=debian:trixie
# Newer than the distributions' own (Debian 13's is too old for our dependencies).
ARG RUST=1.99.1

FROM rust:${RUST}-slim-trixie AS rust

# The page: the same for every machine, so built on the one we're on.
FROM --platform=$BUILDPLATFORM node:24-trixie-slim AS web
WORKDIR /web
COPY web/ ./
RUN npm ci --no-audit --no-fund && npm run build

FROM ${BASE} AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential ca-certificates clang cmake dpkg-dev file libclang-dev nasm pkg-config \
    libavcodec-dev libavfilter-dev libavutil-dev libdrm-dev libgbm-dev libpipewire-0.3-dev \
    libswscale-dev libxkbcommon-dev
COPY --from=rust /usr/local/cargo /usr/local/cargo
COPY --from=rust /usr/local/rustup /usr/local/rustup
ENV PATH=/usr/local/cargo/bin:$PATH CARGO_HOME=/usr/local/cargo RUSTUP_HOME=/usr/local/rustup
# libjpeg-turbo is built in: the distributions' (2.1) is older than what we use (3.0).
ENV TURBOJPEG_SOURCE=vendor WEBDE_WEB_DIST=/web-dist
WORKDIR /src
COPY Cargo.toml Cargo.lock build.rs ./
COPY vendor vendor
COPY crates crates
COPY examples examples
COPY src src
COPY --from=web /web/packages/shell/dist /web-dist
# The commit, for `webde --version` (there's no .git in here).
ARG WEBDE_REV=unknown
RUN WEBDE_REV=$WEBDE_REV cargo build --release --locked --bin webde
COPY contrib contrib
# (LICENSE: with a pattern, so that it may be missing.)
COPY LICENSE* ./
RUN contrib/debian/package.sh target/release/webde /out

# Only the package, for `-o`.
FROM scratch
COPY --from=build /out/ /
