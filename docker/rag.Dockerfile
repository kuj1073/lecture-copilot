# RAG 서버 (Node, 8010) - 외부 패키지 없이 Node 기본 기능만 사용
FROM node:24-alpine
WORKDIR /app
COPY rag/ .
ENV RAG_HOST=0.0.0.0 \
    RAG_PORT=8010
EXPOSE 8010
CMD ["node", "server.js"]
