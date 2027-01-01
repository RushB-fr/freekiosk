FROM node:24-alpine
WORKDIR /app
COPY server.mjs monitor.mjs apk.mjs ./
COPY public ./public
RUN mkdir /data && chown node:node /data
ENV DATA_DIR=/data PORT=8090
USER node
VOLUME /data
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:8090/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.mjs"]
