# 화면 (정적 파일, 5173) - frontend가 stt/src와 rag/client.js를 상대 경로로 불러오므로 같은 구조로 복사
FROM nginx:alpine
COPY frontend/ /usr/share/nginx/html/frontend/
COPY stt/src/ /usr/share/nginx/html/stt/src/
COPY rag/client.js /usr/share/nginx/html/rag/client.js
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
