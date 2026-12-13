FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY server.mjs ./
COPY LICENSE ./
COPY public/ ./public/
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
CMD ["node", "server.mjs"]
