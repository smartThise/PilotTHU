#!/usr/bin/env bash
set -euo pipefail

apk=${1:?Pass the signed APK}
output=${2:?Pass a directory for startup diagnostics}
package=app.pilotthu.client
if [ "$#" -eq 3 ]; then
  if PILOT_CHECK_LOGIN=0 PILOT_CHECK_NATIVE_BACKEND=0 bash "$0" "$3" "$output/original"; then
    echo 'The original APK opened in this emulator'
  fi
  adb shell am force-stop "$package"
  output="$output/updated"
fi
mkdir -p "$output"
save_diagnostics() {
  if [ -n "${logcat_pid:-}" ]; then
    kill "$logcat_pid" 2>/dev/null || true
    wait "$logcat_pid" 2>/dev/null || true
  fi
  adb logcat -b crash -d > "$output/crash.txt" || true
  adb shell dumpsys activity exit-info "$package" > "$output/exits.txt" || true
  cat "$output/crash.txt" "$output/exits.txt"
  grep -E 'FATAL EXCEPTION|RustStdoutStderr|chromium.*(CONSOLE|ERROR)|PilotTHU|app.pilotthu.client' "$output/logcat.txt" | tail -140 || true
  adb exec-out screencap -p > "$output/screen.png" || true
}
trap save_diagnostics EXIT
adb install -r "$apk"
adb logcat -c
adb logcat -v threadtime -b main -b system -b crash > "$output/logcat.txt" &
logcat_pid=$!
adb shell am start -W -n "$package/.MainActivity"

dump_window() {
  timeout 8s adb shell uiautomator dump /sdcard/pilot-startup.xml >/dev/null 2>&1 &&
    adb pull /sdcard/pilot-startup.xml "$1" >/dev/null
}

check_login() {
  if grep -q 'Created by OneTHU Founder' "$output/window.xml"; then
    local skip
    skip=$(python3 - "$output/window.xml" <<'PYUI'
import re, sys, xml.etree.ElementTree as ET
for node in ET.parse(sys.argv[1]).iter("node"):
    text = node.get("text", "") + " " + node.get("content-desc", "")
    if "跳过导引" in text or "Skip" in text:
        x, y, right, bottom = map(int, re.findall(r"\d+", node.get("bounds")))
        if x < right and y < bottom:
            print((x + right) // 2, (y + bottom) // 2)
            break
else:
    sys.exit("Skip onboarding button was not visible")
PYUI
)
    read -r x y <<< "$skip"
    adb shell input tap "$x" "$y"
  fi

  local attempt fields
  for attempt in {1..10}; do
    if dump_window "$output/login.xml" &&
       grep -Eq '登录 PilotTHU|Sign in to PilotTHU|清华统一身份认证|Tsinghua single sign-on' "$output/login.xml"; then
      if fields=$(python3 - "$output/login.xml" <<'PYUI'
import re, sys, xml.etree.ElementTree as ET

def bounds(node):
    return list(map(int, re.findall(r"\d+", node.get("bounds"))))

nodes = list(ET.parse(sys.argv[1]).iter("node"))
webview = next((n for n in nodes if n.get("class") == "android.webkit.WebView"), None)
if webview is None:
    sys.exit("PilotTHU WebView is absent")
_, top, _, bottom = bounds(webview)
if top <= 0 or bottom <= top:
    sys.exit(f"Invalid safe-area WebView bounds: {webview.get('bounds')}")
edit = [n for n in nodes if n.get("class") == "android.widget.EditText"]
if len(edit) < 2 or not any(n.get("password") == "true" for n in edit):
    sys.exit("Account and password fields were not exposed")
for node in edit[:2]:
    x, y, right, low = bounds(node)
    if not top <= y < low <= bottom or x >= right:
        sys.exit(f"Login field is clipped: {node.get('bounds')}")
x, y, right, low = bounds(edit[0])
print((x + right) // 2, (y + low) // 2)
PYUI
      ); then
        break
      fi
      # Autofocus can resize the WebView before its accessible fields are repositioned.
    fi
    sleep 2
  done
  if [ -z "${fields:-}" ]; then
    echo 'The campus login screen was not visible' >&2
    return 1
  fi
  read -r x y <<< "$fields"
  adb shell input tap "$x" "$y"
  adb shell input text 2026000001
  for attempt in {1..5}; do
    if dump_window "$output/login-typing.xml" && grep -q 'text="2026000001"' "$output/login-typing.xml"; then
      adb exec-out screencap -p > "$output/login-typing.png"
      echo 'Campus login fields are accessible and accept typing inside the system insets'
      return 0
    fi
    sleep 2
  done
  echo 'Could not type into the campus login form' >&2
  return 1
}

for attempt in {1..12}; do
  if adb shell pidof "$package" &&
     dump_window "$output/window.xml" &&
     grep -q 'package="app.pilotthu.client"' "$output/window.xml" &&
     grep -Eq 'Created by OneTHU Founder|搜索或描述你的需求|Search or describe|学号|Student ID' "$output/window.xml"; then
    echo 'PilotTHU rendered its first screen'
    if [ "${PILOT_CHECK_NATIVE_BACKEND:-0}" = 1 ]; then
      if adb shell ps -A -o ARGS | grep -E 'libpilot_node\.so.*server/index\.mjs'; then
        echo 'Unexpected Android process running the old backend' >&2
        exit 1
      fi
      forwarded_port=$(adb forward tcp:0 tcp:17421)
      curl --fail --noproxy '*' --silent --show-error --max-time 8 -H 'Host: 127.0.0.1:17421' \
        "http://127.0.0.1:$forwarded_port/health" > "$output/backend-health.txt"
      grep -q '"runtime":"android-native"' "$output/backend-health.txt"
      port_status=$(curl --noproxy '*' --silent --show-error --max-time 8 -w '%{http_code}' \
        -o "$output/command-disabled.txt" -H 'Host: 127.0.0.1:17421' -H 'Content-Type: application/json' \
        -d '{"method":"service/list"}' "http://127.0.0.1:$forwarded_port/cli/v1")
      adb forward --remove "tcp:$forwarded_port"
      test "$port_status" = 403
      grep -q 'COMMAND_ACCESS_DISABLED' "$output/command-disabled.txt"
      echo 'Android native loopback is live and denies commands before consent'
    fi
    if [ "${PILOT_CHECK_LOGIN:-0}" = 1 ]; then check_login; fi
    exit 0
  fi
  sleep 3
done
echo 'PilotTHU did not render its first screen' >&2
exit 1
