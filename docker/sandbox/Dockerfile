# syntax=docker/dockerfile:1.7
# ------------------------------------------------------------------
# Vault Server – Sandbox für Skript-Skills und Code der KI (2.14)
# Läuft OHNE Netz (network_mode: none) als eigener Container neben dem Server; der Server spricht sie über einen
# Unix-Socket in einem geteilten Volume an. Jeder Lauf: frischer Ordner, Skill schreibgeschützt, Limits für Zeit,
# Speicher, Prozesse und Dateigröße.
# Ab 2.24 (T1-01): Der Runner startet als root (nur mit CAP_SETUID, CAP_SETGID und CAP_CHOWN aus der Compose-Datei)
# und besitzt den Socket-Ordner. Jeder Lauf bekommt die uid seines Platzes (20001…, je paralleler Lauf eine) und
# einen privaten Ordner (0700) – fremder Code kann den Socket weder löschen noch ersetzen und die Ordner gleichzeitiger
# Läufe nicht lesen.
# ------------------------------------------------------------------
FROM python:3.12-slim
ARG VERSION=1.0.0
LABEL org.opencontainers.image.title="Vault Server Sandbox" \
      org.opencontainers.image.description="Führt Skripte von KI-Skills ohne Netz aus" \
      org.opencontainers.image.version="${VERSION}"
# Werkzeuge, die Skills oft aufrufen (bash, jq, Node für .js-Skripte).
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini bash jq nodejs fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/* /var/cache/apt/*.bin /var/cache/debconf/*-old /var/log/apt /var/log/dpkg.log
# Python-Pakete für Dokumente und Daten (eigene Schicht: ändert sich seltener als der Runner, öfter als apt).
# Die mitgelieferten Testsuiten der Pakete (pandas allein 55 MB) braucht zur Laufzeit niemand – im selben Schritt
# gelöscht, sonst blieben sie im Image. Die __pycache__-Ordner bleiben: das Dateisystem ist schreibgeschützt, ohne
# sie würde jeder Import neu übersetzen.
RUN pip install --no-cache-dir --disable-pip-version-check pypdf==5.4.0 python-docx==1.1.2 openpyxl==3.1.5 python-pptx==1.0.2 pandas==2.2.3 pillow==11.2.1 markdown==3.8 reportlab==4.4.1 matplotlib==3.10.3 sympy==1.13.3 \
 && find /usr/local/lib/python3.12/site-packages -depth -type d -name tests -exec rm -rf {} + \
 && MPLCONFIGDIR=/tmp/mpl python3 -c "import pandas, numpy, matplotlib.pyplot, openpyxl, docx, pptx, pypdf, PIL, reportlab, markdown, sympy" \
 && rm -rf /tmp/mpl \
 && mkdir -p /sandbox && chmod 0755 /sandbox
COPY docker/sandbox/runner.py /app/runner.py
# Root without further rights (cap_drop ALL + cap_add CHOWN, SETUID, SETGID); user code runs as SANDBOX_UIDS.
USER root
ENV SANDBOX_SOCKET=/sandbox/run.sock \
    SANDBOX_UIDS=20001,20002,20003,20004 \
    TMPDIR=/tmp \
    MPLCONFIGDIR=/tmp
VOLUME ["/sandbox"]
# tini as PID 1 reaps processes a script left behind (else zombies fill the process limit).
ENTRYPOINT ["/usr/bin/tini", "--", "python3", "/app/runner.py"]
