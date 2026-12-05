FROM node:24-trixie-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY tsconfig*.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:24-trixie-slim
# Daily's ARM64 wheel needs the GCC 14 runtime (__arm_tpidr2_save).
# Bookworm's GCC 12 runtime installs the wheel but cannot load it.
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates libgcc-s1 libglib2.0-0t64 libnss3 libasound2t64 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY media-worker/requirements.txt media-worker/requirements.txt
RUN python3 -m venv /app/.venv && /app/.venv/bin/pip install --no-cache-dir -r media-worker/requirements.txt
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./package.json
COPY assets ./assets
COPY media-worker ./media-worker
RUN chown -R node:node /app
USER node
RUN /app/.venv/bin/python media-worker/smoke.py && /app/.venv/bin/python -m unittest discover -s media-worker -p 'test_*.py'
ENV NODE_ENV=production PORT=8080 MEDIA_PYTHON=/app/.venv/bin/python MEDIA_SCRIPT=/app/media-worker/bridge.py
EXPOSE 8080
CMD ["node", "dist/src/main.js"]
