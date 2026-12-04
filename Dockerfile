# EasyFlow server per VPS: interfaccia web + API in un unico binario.

FROM node:22-bookworm AS web
WORKDIR /app/web
# La versione mostrata dall'interfaccia viene da Cargo.toml (vite.config.ts).
COPY Cargo.toml /app/Cargo.toml
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM rust:1-bookworm AS server
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY server ./server
COPY --from=web /app/web/dist ./web/dist
# Sulla VPS serve solo il server: si toglie l'app desktop dal workspace.
RUN sed -i 's/, "desktop\/src-tauri"//' Cargo.toml \
 && cargo build --release -p easyflow-server

FROM debian:bookworm-slim
# Fuso orario: le ore dei lavori (scadenze «entro le 17») sono in ora italiana.
RUN apt-get update && apt-get install -y --no-install-recommends tzdata && rm -rf /var/lib/apt/lists/*
RUN useradd --system --uid 10001 easyflow && mkdir /data && chown easyflow /data
COPY --from=server /app/target/release/easyflow-server /usr/local/bin/easyflow-server
USER easyflow
ENV EASYFLOW_ADDR=0.0.0.0:8080 \
    EASYFLOW_DB=/data/easyflow.db \
    TZ=Europe/Rome
EXPOSE 8080
VOLUME /data
CMD ["easyflow-server"]
