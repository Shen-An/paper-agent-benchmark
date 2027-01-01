# syntax=docker/dockerfile:1
# Paper-agent sandbox image (R03). Build context is prepared by scripts/build-image.sh, which
#  1) runs scripts/prepare-bundle.py to place the assembled paper-agent bundle in ./bundle, and
#  2) stages the locked DSH install (from a prepared directory or via host npm install) in ./dsh-install.
FROM node:24.22.3-bookworm-slim

# Verify the locked Node runtime satisfies DSH 0.4.0-rc.2 engines: ^24.22.3 || >=26.13.1.
RUN node --version && node -e "const [maj,min,patch]=process.versions.node.split('.').map(Number); const ok=(maj===24 && (min>22 || (min===22 && patch>=3))) || maj>26 || (maj===26 && (min>13 || (min===13 && patch>=1))); if (!ok) { console.error('Node ^24.22.3 || >=26.13.1 required'); process.exit(1); }"

# Locked DSH 0.4.0-rc.2, baked from dsh-install/ into /opt/dsh (no global npm link needed).
COPY dsh-install/ /opt/dsh/
RUN node -e "const p=require('/opt/dsh/node_modules/@deepseek-ai/dsh/package.json'); if (p.version !== '0.4.0-rc.2') { console.error('unexpected dsh version ' + p.version); process.exit(1); } console.log('dsh ' + p.version);" \
 && find /opt/dsh -name spawn-helper -type f -exec chmod 0755 {} + \
 && chmod -R a+rX /opt/dsh

# Non-root runtime user (UID/GID 10001).
RUN groupadd --gid 10001 sandbox \
 && useradd --uid 10001 --gid 10001 --home-dir /home/sandbox --create-home --shell /usr/sbin/nologin sandbox

# Baked, assembled paper-agent bundle (real files; no symlinks to the build context).
COPY bundle/ /opt/paper-agent-bundle/
COPY entrypoint.sh /opt/paper-agent/entrypoint.sh
COPY run-meta.mjs /opt/paper-agent/run-meta.mjs
COPY probe-selfcheck.mjs /opt/paper-agent/probe-selfcheck.mjs
ARG BUNDLE_DIGEST=unknown
RUN chmod 0755 /opt/paper-agent/entrypoint.sh \
 && chmod -R a-w /opt/paper-agent-bundle \
 && chmod -R a+rX /opt/paper-agent-bundle /opt/paper-agent \
 && chown -R root:root /opt/paper-agent /opt/paper-agent-bundle

# /workspace/run is intentionally NOT a VOLUME: an empty named volume mounted here inherits
# this directory's owner 10001:10001 from the image layer, so the non-root user can write it.
RUN mkdir -p /workspace/run \
 && chown 10001:10001 /workspace/run \
 && chmod 0755 /workspace/run

LABEL paper-agent.sandbox-image="true" \
      paper-agent.dsh-version="0.4.0-rc.2" \
      paper-agent.bundle-digest="${BUNDLE_DIGEST}"

ENV DSH_HOME=/workspace/run/dsh-home \
    DSH_TELEMETRY_MODE=OFF \
    TMPDIR=/workspace/run/.tmp \
    NODE_ENV=production

WORKDIR /workspace
USER 10001:10001
ENTRYPOINT ["/opt/paper-agent/entrypoint.sh"]
