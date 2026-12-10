# EasyFlow's agent: the assistant's engines (Claude Code, Antigravity) with each person's own account, as EasyMemory's
# (agente/servizio.mjs). It never sees EasyFlow's database or key; it reaches EasyFlow only through its MCP server, with
# a token valid for one turn (server/src/agente.rs).
FROM node:22-bookworm-slim
RUN npm install -g @anthropic-ai/claude-code && npm cache clean --force \
 && apt-get update && apt-get install -y --no-install-recommends git ca-certificates ripgrep curl tzdata \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10002 --create-home agente && mkdir /lavoro && chown agente /lavoro
USER agente
# Antigravity's CLI (agy), with Google's official installer, in the image's home; each person's login lives in their
# own home at run time.
RUN curl -fsSL https://antigravity.google/cli/install.sh | bash
ENV PATH=/home/agente/.local/bin:$PATH
# The service runs as root and starts each person's engines as their own user (servizio.mjs `posto`): the CLIs must be
# readable by everyone.
USER root
RUN chmod -R a+rX /home/agente
COPY servizio.mjs /app/servizio.mjs
ENV LAVORO=/lavoro ASCOLTO=7070 DISABLE_AUTOUPDATER=1 TZ=Europe/Rome
VOLUME /lavoro
EXPOSE 7070
CMD ["node", "/app/servizio.mjs"]
