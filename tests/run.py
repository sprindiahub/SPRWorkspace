"""Run the API suite on a private copy of the backend with an empty database:  python tests/run.py"""
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

root = Path(__file__).resolve().parents[1]
port = os.environ.get("TEST_PORT", "8051")
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
    shutil.copytree(root / "backend", Path(tmp) / "backend", ignore=shutil.ignore_patterns("data", ".env", "venv", "__pycache__"))
    env = {k: v for k, v in os.environ.items() if not k.startswith(("DB_", "SMTP_", "LOGIN_", "SESSION_"))}
    env.update(ADMIN_PASSWORD=secrets.token_hex(8), JWT_SECRET=secrets.token_hex(24), FAKE_MS=str(int(port) + 1000),
               MAIL_SHARED_ENV=str(Path(tmp) / "purchase.env"), GRAPH_LOGIN_URL=f"http://127.0.0.1:{int(port) + 1000}", GRAPH_API_URL=f"http://127.0.0.1:{int(port) + 1000}")
    srv = subprocess.Popen([sys.executable, "-W", "ignore", "-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", port, "--log-level", "warning"],
                           cwd=Path(tmp) / "backend", env=env)
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{port}/api/app-info", timeout=2)
                break
            except OSError:
                time.sleep(0.5)
        rc = subprocess.call([sys.executable, "-W", "ignore", str(root / "tests" / "api_test.py"), f"http://127.0.0.1:{port}"], env=env)
    finally:
        srv.terminate()
        srv.wait(10)
sys.exit(rc)
