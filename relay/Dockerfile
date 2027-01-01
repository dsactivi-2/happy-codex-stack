FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl ffmpeg && rm -rf /var/lib/apt/lists/*
RUN npm install -g happy-server-self-host@1.1.11 && npm cache clean --force
RUN install -d -m 700 -o node -g node /data
ENV DATA_DIR=/data PGLITE_DIR=/data/pglite PORT=3005 HOST=0.0.0.0
USER node
CMD ["sh","-ec","umask 077; if [ ! -e /data/master.key ]; then test ! -d /data/pglite && openssl rand -hex 32 > /data/master.key; fi; test -s /data/master.key; export HANDY_MASTER_SECRET=$(cat /data/master.key); happy-server migrate; exec happy-server serve"]
