FROM node:20-alpine
WORKDIR /app
COPY package.json engine.js notice.js holidays.json server.mjs ./
ENV PORT=8000
EXPOSE 8000
USER node
CMD ["node", "server.mjs"]
