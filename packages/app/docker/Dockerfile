# syntax=docker/dockerfile:1
# The Tessera app, installed from npm: the image runs exactly the published package.
# Built and pushed by .github/workflows/docker.yml as ghcr.io/amarrockz-code/tessera-app.
FROM node:22-bookworm-slim

ARG VERSION
RUN test -n "$VERSION" \
 && npm install --global --omit=dev "@tesserajs/app@${VERSION}" \
 && npm cache clean --force

LABEL org.opencontainers.image.title="Tessera" \
      org.opencontainers.image.description="Self-hosted dashboards: Postgres, MySQL, Redis and Prometheus, with users, roles and a drag-and-drop editor" \
      org.opencontainers.image.licenses="MIT"

# Inside a container the app must listen on all interfaces; publish the port to choose who reaches it.
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3101

USER node
EXPOSE 3101
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3101) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

ENTRYPOINT ["tessera-app"]
CMD ["serve"]
