# syntax=docker/dockerfile:1
# Build context: workers/rsi (root .dockerignore excludes workers/).
# Run `node workers/rsi/runner/prepare-baseline-bundle.mjs` first to generate .docker-baseline/bundle.
FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    ARSI_SOURCE_ROOT=/app/workers/rsi/.upstream/arsi-source \
    RSI_BASELINE_SEED_DIR=/opt/paper-rsi/baseline-seed \
    RSI_WORK_ROOT=/var/lib/paper-rsi/work

WORKDIR /app/workers/rsi
RUN mkdir -p /var/lib/paper-rsi/work /opt/paper-rsi

COPY .upstream/arsi-source /app/workers/rsi/.upstream/arsi-source
COPY lib /app/workers/rsi/lib
COPY extension /app/workers/rsi/extension
COPY operations /app/workers/rsi/operations
COPY policy /app/workers/rsi/policy
COPY runner /app/workers/rsi/runner
COPY src/test-fixtures /app/workers/rsi/src/test-fixtures
COPY proposer.md /app/workers/rsi/proposer.md
COPY .docker-baseline/bundle /opt/paper-rsi/baseline-seed

CMD ["node", "/app/workers/rsi/runner/index.mjs"]
