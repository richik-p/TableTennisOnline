# One small image: the Node server that serves the page and runs the matches.
FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production

# Dependencies first, so this layer is reused until package files change.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server ./server
COPY shared ./shared
COPY public ./public

USER node
ENV PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" || exit 1

CMD ["node", "server/index.js"]
