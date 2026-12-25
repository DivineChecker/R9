FROM node:24-bookworm-slim AS node

FROM node AS site
WORKDIR /src
COPY frontend/ ./
COPY deploy/frontend.lock.txt /tmp/yarn.lock
RUN rm -f .env && cp /tmp/yarn.lock yarn.lock && yarn install --frozen-lockfile --non-interactive --network-timeout 600000 && REACT_APP_BACKEND_URL= yarn build

FROM caddy:2-alpine AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=site /src/build /srv

FROM python:3.11-slim-bookworm AS api
RUN apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates build-essential procps && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && ln -s ../lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack && corepack enable
ENV PLAYWRIGHT_BROWSERS_PATH=/pw-browsers PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
RUN pip install --no-cache-dir --target /opt/rev9-browser playwright==1.66.1 \
    && PYTHONPATH=/opt/rev9-browser python3 -m playwright install --with-deps --only-shell chromium && chmod -R a+rX /pw-browsers /opt/rev9-browser
RUN groupadd -g 1500 rev9sbx && useradd -u 1500 -g 1500 --no-create-home rev9sbx
WORKDIR /app/backend
COPY deploy/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt
COPY backend/*.py ./
COPY frontend/server /app/frontend/server
RUN chmod 700 /app/backend
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8001", "--timeout-graceful-shutdown", "20"]
