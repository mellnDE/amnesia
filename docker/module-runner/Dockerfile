# syntax=docker/dockerfile:1.7
# ------------------------------------------------------------------
# Vault Server – Isolierter Runner für Modul-Backends (2.37)
# Läuft OHNE Netz (network_mode: none) als eigener Container neben dem Server; der Server spricht ihn über einen
# Unix-Socket in einem geteilten Volume an. Jeder Lauf: frischer Ordner, nur Node-Stdlib im Bootstrap, Limits für Zeit
# und Speicher.
# Der Runner startet als root (nur mit CAP_SETUID, CAP_SETGID und CAP_CHOWN aus der Compose-Datei) und besitzt den
# Socket-Ordner. Jeder Lauf bekommt eine eigene Slot-UID (MODULE_RUNNER_UIDS) und einen privaten Ordner (0700).
# ------------------------------------------------------------------
FROM node:24-bookworm-slim
ARG VERSION=1.0.0
LABEL org.opencontainers.image.title="Vault Server Module Runner" \
      org.opencontainers.image.description="Führt Backend-Code installierter Module ohne Netz aus" \
      org.opencontainers.image.version="${VERSION}"

RUN apt-get update \
 && apt-get install -y --no-install-recommends tini \
 && rm -rf /var/lib/apt/lists/* /var/cache/apt/*.bin /var/cache/debconf/*-old /var/log/apt /var/log/dpkg.log \
 && mkdir -p /module-runner && chmod 0755 /module-runner \
 && for uid in 21001 21002 21003 21004; do \
      groupadd --gid "$uid" "vmr${uid}" && useradd --uid "$uid" --gid "$uid" --no-create-home --shell /usr/sbin/nologin "vmr${uid}"; \
    done

COPY docker/module-runner/runner.mjs /app/runner.mjs

# Root without further rights (cap_drop ALL + cap_add CHOWN, SETUID, SETGID); module code runs as MODULE_RUNNER_UIDS.
USER root
ENV MODULE_RUNNER_SOCKET=/module-runner/run.sock \
    MODULE_RUNNER_UIDS=21001,21002,21003,21004 \
    TMPDIR=/tmp
VOLUME ["/module-runner"]
ENTRYPOINT ["/usr/bin/tini", "--", "node", "/app/runner.mjs"]
