FROM node:24.19.0-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv python3-pip python3-pytest socat \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node -m 0750 /workspace \
    && touch /workspace/.rev9-workspace \
    && chown node:node /workspace/.rev9-workspace
RUN npm install --global --no-audit --no-fund typescript@5.8.3 vite@6.3.5
COPY copy-workspace.py build.py /opt/rev9/
WORKDIR /workspace
ENV HOME=/workspace TERM=xterm-256color
USER node
CMD ["/bin/bash", "--noprofile", "--norc", "-i"]
