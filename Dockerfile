
FROM node:22-bookworm-slim

# Production environment
ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/data
ENV AUTH_DIR=/data/auth
ENV DB_PATH=/data/rb-whatsapp.sqlite

WORKDIR /app

# Install Git and native build dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    ca-certificates \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

# Rewrite GitHub SSH URLs to HTTPS
# No SSH client, private key or SSH authentication required
RUN git config --global url."https://github.com/".insteadOf "ssh://git@github.com/" \
    && git config --global --add url."https://github.com/".insteadOf "git+ssh://git@github.com/" \
    && git config --global --add url."https://github.com/".insteadOf "git@github.com:" \
    && git config --global --add url."https://github.com/".insteadOf "ssh://git@github.com:"

# Copy dependency manifests
COPY package*.json ./

# Install production dependencies
RUN npm install --omit=dev --no-audit --no-fund

# Copy application source
COPY . .

# Create persistent data directories
RUN mkdir -p /data/auth /data/tmp \
    && chown -R node:node /app /data

# Run as non-root user
USER node

# Railway port
EXPOSE 3000

# Start application
CMD ["npm", "start"]

