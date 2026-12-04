# npm 없이 node 실행 파일만 설치(외부 패키지를 쓰지 않으므로 npm이 필요 없음)
FROM alpine:3.22
RUN apk add --no-cache nodejs && addgroup -S app && adduser -S app -G app
WORKDIR /app
COPY package.json engine.js notice.js holidays.json server.mjs ./
ENV PORT=8000
EXPOSE 8000
USER app
CMD ["node", "server.mjs"]
