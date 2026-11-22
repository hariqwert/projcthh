FROM node:22-bookworm-slim

WORKDIR /app

# Install runtime dependencies for yt-dlp and media streams
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    ffmpeg \
    python3 \
    git \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN npm install --legacy-peer-deps

COPY . .

# Run TypeScript check and architectural validation during image build
RUN npm run lint && npm run build && node scripts/ci-validate.js

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/system/public-status?page=/consumet.html || exit 1

CMD ["npm", "start"]
