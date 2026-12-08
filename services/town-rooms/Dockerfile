FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY ro-survivors-frontend-2026-12-02/standalone-town-protocol.js ro-survivors-frontend-2026-12-02/standalone-town-whisper.js ./ro-survivors-frontend-2026-12-02/
COPY ro-survivors-frontend-2026-12-02/standalone-coop-protocol.js ./ro-survivors-frontend-2026-12-02/
COPY services/town-rooms/server.mjs services/town-rooms/coop.mjs ./services/town-rooms/
ENV NODE_ENV=production PORT=8899
USER node
EXPOSE 8899
CMD ["node", "services/town-rooms/server.mjs"]
