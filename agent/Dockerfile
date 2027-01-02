FROM node:24-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git openssh-client curl qrencode bubblewrap socat ripgrep python3 procps unzip && rm -rf /var/lib/apt/lists/*
RUN set -eu; case "$(dpkg --print-architecture)" in \
 amd64) arch=x64; sum=98c5c2a7047ad29003fd7f10593f013386987b3afe44f0069d7f5ba37a61b110;; \
 arm64) arch=arm64; sum=46bb031a7009a617a9f9ed5b3b5e66bf973bda64c0a19b93dd71719df82827a3;; *) exit 1;; esac; \
 curl -fSL --retry 3 "https://github.com/slopus/happy-agent/releases/download/v2026.12.6/happy-agent-2026.12.6-linux-$arch.tar.gz" -o /tmp/a.tgz; \
 echo "$sum  /tmp/a.tgz" | sha256sum -c -; tar xzf /tmp/a.tgz -C /tmp; \
 install "/tmp/happy-agent-linux-$arch" /usr/local/bin/happy-agent; rm /tmp/a.tgz /tmp/happy-agent-linux-*
RUN npm install -g @openai/codex@0.180.0 && codex --version && npm cache clean --force
RUN npm install -g @anthropic-ai/claude-code@2.1.358 && claude --version && npm cache clean --force
ENV HOME=/home/node
RUN install -d -o node -g node /workspace /home/node/happy /home/node/happy/config
COPY --chown=node:node happy.toml /home/node/happy/config/
COPY --chmod=755 manage.mjs /opt/manage.mjs
RUN ln -s /opt/manage.mjs /usr/local/bin/manage
RUN install -d -m 700 -o node -g node /bridge /join-build /join-test
COPY --chmod=644 pair.mjs accounts.mjs bridge.mjs plugins.mjs start.sh /opt/
USER node
WORKDIR /workspace
CMD ["sh","/opt/start.sh"]
