
# ============================================================
# RB WHATSAPP MANAGER - RAILWAY ALL-IN-ONE DOCKERFILE
# Node.js 22 | Baileys | SQLite | Git HTTPS compatibility
# ============================================================

FROM node:22-bookworm-slim

# ------------------------------------------------------------
# 1. Environment configuration
# ------------------------------------------------------------

ENV NODE_ENV=production
ENV DATA_DIR=/data
ENV AUTH_DIR=/data/auth
ENV DB_PATH=/data/rb-whatsapp.sqlite
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
ENV NPM_CONFIG_FUND=false
ENV NPM_CONFIG_AUDIT=false
ENV NPM_CONFIG_FETCH_RETRIES=5
ENV NPM_CONFIG_FETCH_RETRY_MINTIMEOUT=20000
ENV NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT=120000
ENV NPM_CONFIG_FETCH_TIMEOUT=300000

WORKDIR /app

# ------------------------------------------------------------
# 2. Install system dependencies
# ------------------------------------------------------------

RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    ca-certificates \
    curl \
    wget \
    python3 \
    make \
    g++ \
    pkg-config \
    libc6 \
    libstdc++6 \
    tini \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# ------------------------------------------------------------
# 3. Configure GitHub SSH to HTTPS conversion
# ------------------------------------------------------------

RUN git config --global url."https://github.com/".insteadOf "ssh://git@github.com/" \
    && git config --global --add url."https://github.com/".insteadOf "git+ssh://git@github.com/" \
    && git config --global --add url."https://github.com/".insteadOf "ssh://github.com/" \
    && git config --global --add url."https://github.com/".insteadOf "git+ssh://github.com/" \
    && git config --global --add url."https://github.com/".insteadOf "git@github.com:" \
    && git config --global --add url."https://github.com/".insteadOf "git://github.com/" \
    && git config --global --add url."https://github.com/".insteadOf "github:"

# ------------------------------------------------------------
# 4. Verify build environment
# ------------------------------------------------------------

RUN node --version \
    && npm --version \
    && git --version \
    && python3 --version \
    && g++ --version \
    && git config --global --list

# ------------------------------------------------------------
# 5. Copy dependency manifests
# ------------------------------------------------------------

COPY package*.json ./

# ------------------------------------------------------------
# 6. Install Node.js production dependencies
# ------------------------------------------------------------

RUN npm install \
    --omit=dev \
    --no-audit \
    --no-fund \
    --prefer-online \
    --fetch-retries=5 \
    --fetch-retry-mintimeout=20000 \
    --fetch-retry-maxtimeout=120000 \
    --fetch-timeout=300000 \
    --foreground-scripts

# ------------------------------------------------------------
# 7. Copy complete application
# ------------------------------------------------------------

COPY . .

# ------------------------------------------------------------
# 8. Create persistent application directories
# ------------------------------------------------------------

RUN mkdir -p \
    /data \
    /data/auth \
    /data/tmp \
    /app/logs \
    && chmod 755 /data \
    && chown -R node:node /app /data

# ------------------------------------------------------------
# 9. Production permissions
# ------------------------------------------------------------

USER node

# ------------------------------------------------------------
# 10. Railway application port
# ------------------------------------------------------------

EXPOSE 3000

# ------------------------------------------------------------
# 11. Container initialization
# ------------------------------------------------------------

ENTRYPOINT ["/usr/bin/tini", "--"]

# ------------------------------------------------------------
# 12. Start RB WhatsApp Manager
# ------------------------------------------------------------

CMD ["npm", "start"]

# ============================================================
# END OF RB WHATSAPP MANAGER DOCKERFILE
# ============================================================
