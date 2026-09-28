FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    PATH=/opt/pypdf/bin:$PATH

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates python3 python3-venv \
    && python3 -m venv /opt/pypdf \
    && /opt/pypdf/bin/pip install --no-cache-dir pypdf \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.mjs ./
COPY lib ./lib
COPY public ./public
COPY scripts/extract-pdf.swift ./scripts/extract-pdf.swift

RUN mkdir -p /app/data && chown -R node:node /app

USER node

EXPOSE 4317

HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --start-interval=2s --retries=20 \
  CMD node -e "fetch('http://127.0.0.1:4317/login').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["npm", "start"]
