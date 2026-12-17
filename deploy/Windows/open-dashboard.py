"""Start the installed server and open its dashboard in the default browser."""

import ctypes
import os
from pathlib import Path
import subprocess
import time
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, build_opener

import psutil


def launch(root: Path, port: int = 22267) -> None:
    executable = root / "alasd.exe"
    url = f"http://127.0.0.1:{port}"
    http = build_opener(ProxyHandler({}))

    def dashboard_ready() -> bool:
        for connection in psutil.net_connections(kind="tcp4"):
            if connection.status != psutil.CONN_LISTEN or connection.laddr.port != port:
                continue
            if connection.laddr.ip not in ("127.0.0.1", "0.0.0.0"):
                continue
            try:
                program = Path(psutil.Process(connection.pid).exe()) if connection.pid else None
            except psutil.NoSuchProcess:
                continue
            except psutil.AccessDenied:
                program = None
            if program != executable:
                raise RuntimeError(f"Port {port} is in use. Close the other server and open ALAS again.")
            try:
                with http.open(url + "/api/v1/health", timeout=1):
                    return True
            except HTTPError as error:
                return error.code == 401
            except URLError:
                return False
        return False

    if not dashboard_ready():
        server = subprocess.Popen(
            [executable, "--port", str(port)], cwd=root, creationflags=subprocess.CREATE_NEW_CONSOLE
        )
        deadline = time.monotonic() + 20
        while not dashboard_ready():
            if server.poll() is not None or time.monotonic() >= deadline:
                raise RuntimeError("The ALAS server did not start. Check its console for details.")
            time.sleep(0.2)
    os.startfile(url + "/dashboard/")


if __name__ == "__main__":
    try:
        launch(Path(__file__).resolve().parent)
    except (OSError, RuntimeError) as error:
        ctypes.windll.user32.MessageBoxW(None, str(error), "ALAS Modernize", 0x10)
        raise SystemExit(1) from None
