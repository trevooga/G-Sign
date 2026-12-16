FROM node:24-bookworm-slim AS frontend
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM golang:1.25-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=frontend /src/internal/web/dist ./internal/web/dist
RUN --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=1 go build -trimpath -ldflags='-s -w' -o /g-sign ./cmd/g-sign

FROM python:3.13-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tzdata && rm -rf /var/lib/apt/lists/* && groupadd -g 10001 gsign && useradd -u 10001 -g gsign -M gsign && mkdir /data && chown gsign:gsign /data
COPY python/requirements.txt /opt/g-sign-python/requirements.txt
RUN pip install --no-cache-dir --require-hashes -r /opt/g-sign-python/requirements.txt
COPY --from=build /g-sign /usr/local/bin/g-sign
COPY THIRD_PARTY_NOTICES.txt /usr/share/doc/g-sign/THIRD_PARTY_NOTICES.txt
USER gsign
ENV G_SIGN_ADDR=0.0.0.0:8088 G_SIGN_DATA_DIR=/data
EXPOSE 8088
ENTRYPOINT ["/usr/local/bin/g-sign"]
