# Latism in one container: the app, TeX Live and the omp assistant.
#
#   docker run -d --name latism -p 3001:3001 -v latism-data:/data <image>
#
# Then open http://localhost:3001. Sign-in is off and TeX runs inside this container (no Docker
# sandbox per project), so it is meant for one person or a trusted LAN. Pass -e GEMINI_API_KEY=...
# (free key: https://aistudio.google.com/apikey) to turn the assistant on.

# The client bundle is the same on every CPU, so it is built once on the build machine.
FROM --platform=$BUILDPLATFORM node:24-trixie-slim AS client
WORKDIR /app
COPY . .
RUN npm ci --no-audit --no-fund --loglevel=error && npm run build

# Server dependencies for the target CPU (tsx ships a native esbuild binary).
FROM node:24-trixie-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --workspace server --no-audit --no-fund --loglevel=error

FROM texlive/texlive:latest
ARG TARGETARCH
ENV DEBIAN_FRONTEND=noninteractive
RUN sed -i 's/^Components: main$/Components: main contrib/' /etc/apt/sources.list.d/*.sources 2>/dev/null; \
    apt-get update -q \
 && apt-get install -y -q --no-install-recommends ca-certificates curl git \
 && echo ttf-mscorefonts-installer msttcorefonts/accepted-mscorefonts-eula select true | debconf-set-selections \
 && (apt-get install -y -q --no-install-recommends ttf-mscorefonts-installer || echo "WARNING: Microsoft core fonts not installed") \
 && rm -rf /var/lib/apt/lists/*
RUN arch=$([ "$TARGETARCH" = arm64 ] && echo arm64 || echo x64) \
 && curl -fsSL -o /usr/local/bin/omp "https://github.com/can1357/oh-my-pi/releases/latest/download/omp-linux-$arch" \
 && chmod 755 /usr/local/bin/omp
COPY --from=node:24-trixie-slim /usr/local/bin/node /usr/local/bin/node

WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY package.json ./
COPY server server
COPY mcp/src mcp/src
COPY --from=client /app/client/dist client/dist
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/latism-entrypoint
RUN useradd -m -u 10001 latism && mkdir /data && chown latism:latism /data

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    DATA_DIR=/data \
    TEX_SANDBOX=off \
    AI_MODEL=gemini-3-flash-preview,gemini-2.5-flash,gemini-3.5-flash-lite \
    AI_THINKING=minimal
USER latism
VOLUME /data
EXPOSE 3001
WORKDIR /app/server
ENTRYPOINT ["latism-entrypoint"]
CMD ["node", "--import", "tsx", "src/index.ts"]
