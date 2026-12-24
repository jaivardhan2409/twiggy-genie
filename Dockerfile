FROM node:24-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-slim
ENV NODE_ENV=production TRUST_PROXY=1 HOST=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/server ./server
COPY --from=build --chown=node:node /app/data ./data
COPY --from=build --chown=node:node /app/web/dist ./web/dist
RUN mkdir .data && chown node:node .data
USER node
EXPOSE 8787
CMD ["node", "server/index.ts"]
