"""Private stdin/stdout bridge. Only the child kernel runs notebook code."""
import sys

# Keep workspace modules out of the bridge itself. The kernel imports from the notebook directory.
if sys.path and not sys.path[0]:
    sys.path.pop(0)

import json
import os
import queue
import secrets
import subprocess
import tempfile
import threading
import time

MAX_OUTPUT = 4 * 1024 * 1024


def reply(value):
    print(json.dumps(value, ensure_ascii=False), flush=True)


def execute(client, kernel, source):
    request = client.execute(source, allow_stdin=False, stop_on_error=True)
    outputs = []
    count = None
    size = 0
    clear = truncated = False
    deadline = time.monotonic() + 3600
    while True:
        if kernel.poll() is not None or time.monotonic() > deadline:
            raise RuntimeError("Kernel exited or timed out")
        try:
            msg = client.get_iopub_msg(timeout=1)
        except queue.Empty:
            continue
        if msg["parent_header"].get("msg_id") != request:
            continue
        kind, data = msg["msg_type"], msg["content"]
        if kind == "status" and data["execution_state"] == "idle":
            break
        if kind == "execute_input":
            count = data["execution_count"]
        if kind == "clear_output":
            clear = True
            if data.get("wait"):
                continue
        elif kind not in ("stream", "execute_result", "display_data", "error"):
            continue
        if clear:
            outputs.clear()
            size = 0
            clear = truncated = False
        if kind == "clear_output" or truncated:
            continue
        if kind in ("execute_result", "display_data"):
            out = {"data": {k: v for k, v in data["data"].items()
                            if k in ("text/plain", "image/png", "image/jpeg")}, "metadata": {}}
            if kind == "execute_result":
                out["execution_count"] = data["execution_count"]
        elif kind == "error":
            out = {k: data[k] for k in ("ename", "evalue", "traceback")}
        else:
            out = {"name": data["name"], "text": data["text"]}
        out["output_type"] = kind
        size += len(json.dumps(out, ensure_ascii=False).encode())
        if size > MAX_OUTPUT or len(outputs) >= 1000:
            truncated = True
            outputs.append({"output_type": "stream", "name": "stderr",
                            "text": "[MPAC: output truncated at 4 MiB or 1000 messages]\n"})
        else:
            outputs.append(out)
    # Drain the shell channel too, including errors without an IOPub traceback.
    while True:
        response = client.get_shell_msg(timeout=10)
        if response["parent_header"].get("msg_id") == request:
            break
    result = response["content"]
    return {"outputs": outputs, "execution_count": result.get("execution_count", count),
            "failed": result["status"] != "ok", "python": sys.executable}


def main():
    from jupyter_client import BlockingKernelClient
    from jupyter_client.connect import write_connection_file
    import ipykernel  # Check the selected environment before spawning it.

    with tempfile.TemporaryDirectory(prefix="mpac-kernel-") as directory:
        filename, _ = write_connection_file(os.path.join(directory, "connection.json"),
                                           ip="127.0.0.1", key=secrets.token_hex(32).encode())
        client = BlockingKernelClient(connection_file=filename)
        client.load_connection_file()
        # Shell commands in cells should find the selected Python and pip too.
        env = dict(os.environ, IPY_PARENT_PID=str(os.getpid()))
        env["PATH"] = os.path.dirname(sys.executable) + os.pathsep + os.environ.get("PATH", os.defpath)
        if sys.prefix != sys.base_prefix:
            env["VIRTUAL_ENV"] = sys.prefix
        elif os.path.isdir(os.path.join(sys.prefix, "conda-meta")):
            env["CONDA_PREFIX"] = sys.prefix
        # Never launch a command specified by the document or a kernelspec.
        kernel = subprocess.Popen(
            [sys.executable, "-m", "ipykernel_launcher", "-f", filename],
            env=env,
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            client.start_channels()
            client.wait_for_ready(timeout=30)
            os.unlink(filename)
            os.rmdir(directory)
            for line in sys.stdin:
                reply(execute(client, kernel, json.loads(line)))
        finally:
            client.stop_channels()
            if kernel.poll() is None:
                kernel.kill()
            kernel.wait()


def watch_parent(parent):
    # A running cell can outlive a closed stdin. Stop the private process
    # group if the desktop process exits during a blocking execution.
    while os.getppid() == parent:
        time.sleep(1)
    os.killpg(os.getpgrp(), 9)


if __name__ == "__main__":
    if os.getpgrp() == os.getpid():
        threading.Thread(target=watch_parent, args=(os.getppid(),), daemon=True).start()
    try:
        main()
    except ImportError:
        reply({"error": "missing", "python": sys.executable})
    except Exception as exc:
        reply({"error": str(exc)[:500], "python": sys.executable})
