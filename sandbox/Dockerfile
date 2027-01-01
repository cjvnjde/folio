FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    MPLBACKEND=Agg \
    MPLCONFIGDIR=/opt/sandbox/mplcache

COPY requirements.txt /opt/sandbox/requirements.txt

RUN pip install --no-cache-dir -r /opt/sandbox/requirements.txt \
 && mkdir -p /opt/sandbox/mplcache \
 && python3 -c "import matplotlib.font_manager; matplotlib.font_manager._load_fontmanager(try_read_cache=False)" \
 && groupadd -g 10001 folio \
 && useradd -u 10002 -g 10001 --home-dir /nonexistent --no-create-home --shell /usr/sbin/nologin sandbox \
 && install -d -m 0750 -o sandbox -g folio /run/sandbox \
 && install -d -m 0700 -o sandbox -g folio /work \
 && chmod -R a+rX /opt/sandbox/mplcache

COPY --chmod=0555 server.py /opt/sandbox/server.py

ENV SANDBOX_SOCKET=/run/sandbox/sandbox.sock \
    SANDBOX_WORK_DIR=/work \
    SANDBOX_SHARED_DIRS=/tmp:/dev/shm:/run/sandbox \
    SANDBOX_MPL_CACHE=/opt/sandbox/mplcache

USER sandbox
WORKDIR /work

HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["python3", "/opt/sandbox/server.py", "--healthcheck"]
ENTRYPOINT ["python3", "/opt/sandbox/server.py"]
