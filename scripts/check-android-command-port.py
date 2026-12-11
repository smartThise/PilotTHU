"""Check the real Android loopback port with a consent fixture on CI's emulator."""
import json
import secrets
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path
from tempfile import TemporaryDirectory

PACKAGE = "app.pilotthu.client"
POLICY = f"/data/user/0/{PACKAGE}/command-access.json"
DEVICE_FIXTURE = "/data/local/tmp/pilotthu-command-test.json"
HOST = "127.0.0.1:17421"


def adb(*args):
    return subprocess.run(["adb", *args], check=True, text=True, capture_output=True).stdout.strip()


def exchange(port, method, params=None, *, token=None, origin=None):
    headers = {"Host": HOST, "Content-Type": "application/json"}
    if token is not None:
        headers["Authorization"] = "Bearer " + token
    if origin:
        headers["Origin"] = origin
    body = json.dumps({"method": method, "params": params}).encode()
    request = urllib.request.Request(f"http://127.0.0.1:{port}/cli/v1", body, headers)
    # Only the direct ADB-forwarded port is meaningful in this test.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=8) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as response:
        return response.code, json.load(response)


def main():
    assert adb("shell", "getprop", "ro.kernel.qemu") == "1", "Use the CI emulator"
    adb("root")
    adb("wait-for-device")
    assert adb("shell", "id", "-u") == "0", "Use a disposable rootable emulator"

    token = secrets.token_hex(32)
    forwarded = None
    adb("shell", "am", "force-stop", PACKAGE)
    # The smoke test starts a fresh app profile. Preserve any unexpected file
    # rather than replacing an existing consent choice.
    assert adb("shell", f"if [ -e {POLICY} ]; then echo present; fi") == ""
    try:
        with TemporaryDirectory() as tmp:
            local = Path(tmp) / "consent.json"
            local.write_text(json.dumps({"enabled": True, "token": token, "owners": {}}))
            adb("push", str(local), DEVICE_FIXTURE)
        owner = adb("shell", "stat", "-c", "%u:%g", f"/data/user/0/{PACKAGE}")
        assert all(part.isdigit() for part in owner.split(":"))
        adb("shell", "cp", DEVICE_FIXTURE, POLICY)
        adb("shell", "chown", owner, POLICY)
        adb("shell", "chmod", "600", POLICY)
        adb("shell", "restorecon", POLICY)

        adb("shell", "am", "start", "-W", "-n", f"{PACKAGE}/.MainActivity")
        forwarded = adb("forward", "tcp:0", "tcp:17421")
        status, result = None, None
        for _ in range(20):
            try:
                status, result = exchange(forwarded, "service/list", token=token)
                if status == 200:
                    break
            except (urllib.error.URLError, TimeoutError, OSError):
                pass
            time.sleep(1)
        assert status == 200 and result["ok"], (status, result)
        expected = {"info.schoolCalendar", "learn.submitHomework", "card.info", "library.book", "libroom.book",
                    "venue.rooms", "xk.changeVolunteer", "cloud.upload", "yuketang.courses", "mail.send", "madmodel.chat",
                    "pilotthu.learn_trace"}
        found = {row["name"] for row in result["value"]["operations"]}
        assert expected.issubset(found), sorted(expected - found)
        assert exchange(forwarded, "service/list")[0] == 401
        assert exchange(forwarded, "service/list", token=token, origin="https://other.invalid")[0] == 403
        status, result = exchange(forwarded, "service/call", {"operation": "auth.status"}, token=token)
        assert status == 200 and result["ok"] and not result["value"]["authenticated"]
        status, result = exchange(forwarded, "service/call", {"operation": "learn.submitHomework"}, token=token)
        assert status == 200 and result["code"] == "CONFIRMATION_REQUIRED"
        print(f"The Android local endpoint served {len(found)} operations and enforced origin, token and write confirmation")
    finally:
        if forwarded is not None:
            adb("forward", "--remove", "tcp:" + forwarded)
        adb("shell", "am", "force-stop", PACKAGE)
        adb("shell", "rm", "-f", POLICY, DEVICE_FIXTURE)


if __name__ == "__main__":
    main()
