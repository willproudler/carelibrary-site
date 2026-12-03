FROM python:3.12-slim
WORKDIR /opt/care
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --uid 10001 --create-home reader && mkdir -p /reader/home && chown -R reader /reader
COPY software/ software/
COPY covers/ covers/
COPY worker.py published.carelibrary seed.sha256 ./
ENV HOME=/reader/home PYTHONDONTWRITEBYTECODE=1
USER reader
CMD ["python", "/opt/care/worker.py"]
