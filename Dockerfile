FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app

# Git is required because one of the WhatsApp protocol dependencies is resolved
# from a Git repository by npm. Build tools are needed by native SQLite modules.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm install --omit=dev

COPY . .
RUN mkdir -p /data/auth /data/tmp \
    && chown -R node:node /app /data

USER node
EXPOSE 3000
CMD ["npm","start"]
