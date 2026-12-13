# BIOTENSOR License Server image (BT-03). Build from the workspace root:
#   docker build -f 02-LICENSE-MANAGER/deployment/Dockerfile -t biotensor/license-server:dev .
# The image contains no keys, passwords or databases: they come from volumes / environment at run time.

FROM ghcr.io/astral-sh/uv:0.11.21 AS uv

FROM python:3.11-slim-bookworm AS build
COPY --from=uv /uv /usr/local/bin/uv
WORKDIR /src
COPY 02-LICENSE-MANAGER/pyproject.toml 02-LICENSE-MANAGER/uv.lock ./
COPY 02-LICENSE-MANAGER/server/pyproject.toml server/pyproject.toml
COPY 02-LICENSE-MANAGER/client-sdk/pyproject.toml client-sdk/pyproject.toml
COPY 02-LICENSE-MANAGER/test-client/pyproject.toml test-client/pyproject.toml
# Locked, hash-checked third-party dependencies of the server only (no dev / test tools in the image).
RUN uv export --frozen --package bt-license-server --no-dev --no-emit-workspace -o /tmp/req.txt \
 && python -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir --require-virtualenv --require-hashes -r /tmp/req.txt
COPY 02-LICENSE-MANAGER/server server
RUN /opt/venv/bin/pip install --no-cache-dir --no-deps ./server

FROM python:3.11-slim-bookworm
LABEL org.opencontainers.image.title="BIOTENSOR License Server" \
      org.opencontainers.image.source="02-LICENSE-MANAGER"
RUN groupadd --system --gid 10001 bt && useradd --system --uid 10001 --gid bt --home /app --shell /usr/sbin/nologin bt
COPY --from=build /opt/venv /opt/venv
COPY 02-LICENSE-MANAGER/admin-dashboard /app/admin-dashboard
COPY 07-SHARED/design-system/tokens /app/design-system/tokens
COPY 07-SHARED/design-system/components /app/design-system/components
COPY 02-LICENSE-MANAGER/deployment/entrypoint.sh /app/entrypoint.sh
RUN chmod 0555 /app/entrypoint.sh && mkdir -p /keys && chown bt:bt /keys && chmod 0700 /keys
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    BT_LICENSE_KEYS_DIR=/keys \
    BT_LICENSE_ADMIN_STATIC_DIR=/app/admin-dashboard \
    BT_LICENSE_DESIGN_SYSTEM_DIR=/app/design-system
USER bt
WORKDIR /app
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8080/readyz', timeout=2).status == 200 else 1)"
ENTRYPOINT ["/app/entrypoint.sh"]
