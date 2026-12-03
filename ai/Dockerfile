FROM node:22-alpine
ARG GIT_SHA=development
ARG BUILD_TIME=unknown
LABEL org.opencontainers.image.revision="$GIT_SHA" \
      org.opencontainers.image.created="$BUILD_TIME" \
      org.opencontainers.image.source="https://github.com/sweet0416/turzx-theme-studio"
WORKDIR /app
RUN mkdir -p /state && chown node:node /state
COPY --chown=node:node server.mjs provider.mjs quota.mjs schema.mjs ./
USER node
EXPOSE 8081
HEALTHCHECK --interval=30s --timeout=4s --start-period=3s --retries=3 CMD wget -qO /dev/null http://127.0.0.1:8081/api/ai/status || exit 1
CMD ["node", "server.mjs"]
