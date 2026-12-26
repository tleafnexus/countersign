# Countersign - a self-hosted registration portal
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# better-sqlite3 ships ready-made for Alpine. Without --ignore-scripts, npm tries to compile it anyway.
RUN npm ci --omit=dev --ignore-scripts && node -e "new (require('better-sqlite3'))(':memory:').close()"

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data BACKUP_DIR=/backups PUBLIC_PORT=7229 ADMIN_PORT=7230
# su-exec drops to the "node" user; tzdata lets TZ set the hour of the nightly backup.
RUN apk add --no-cache su-exec tzdata
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
COPY server ./server
COPY public ./public
COPY tools/restore.js ./tools/restore.js
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh && mkdir -p /data /backups && chown node:node /data /backups
VOLUME /data
EXPOSE 7229 7230
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- "http://127.0.0.1:$PUBLIC_PORT/healthz" >/dev/null || exit 1
# Starts as root only long enough to fix the folders' owner, then runs as "node".
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server/index.js"]
