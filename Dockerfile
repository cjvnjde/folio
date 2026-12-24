FROM node:26-trixie-slim AS frontend
RUN npm install --global npm@12.2.3 --no-audit --no-fund
WORKDIR /src/web
COPY web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
ARG FOLIO_BUILD_ID
RUN npm run build

FROM golang:1.27-trixie AS backend
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ cmd/
COPY internal/ internal/
COPY docs/ docs/
COPY web/*.go web/
COPY --from=frontend /src/web/dist web/dist
RUN CGO_ENABLED=1 go build -tags embed -trimpath -ldflags='-s -w' -o /workspace ./cmd/workspace

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/* \
 && useradd -u 10001 --home-dir /data --no-create-home --shell /usr/sbin/nologin folio \
 && install -d -m 0700 -o folio -g folio /data
COPY --from=backend /workspace /app/workspace
ENV DATA_DIR=/data LISTEN_ADDR=0.0.0.0:8080
WORKDIR /app
USER folio
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["/app/workspace", "healthcheck"]
ENTRYPOINT ["/app/workspace"]
