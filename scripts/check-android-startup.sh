#!/usr/bin/env bash
set -euo pipefail

apk=${1:?Pass the signed APK}
output=${2:?Pass a directory for startup diagnostics}
package=app.pilotthu.client
if [ "$#" -eq 3 ]; then
  if bash "$0" "$3" "$output/original"; then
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

for attempt in {1..12}; do
  if adb shell pidof "$package" &&
     timeout 8s adb shell uiautomator dump /sdcard/pilot-startup.xml >/dev/null 2>&1 &&
     adb pull /sdcard/pilot-startup.xml "$output/window.xml" >/dev/null &&
     grep -q 'package="app.pilotthu.client"' "$output/window.xml" &&
     grep -Eq 'Created by OneTHU Founder|搜索或描述你的需求|Search or describe|学号|Student ID' "$output/window.xml"; then
    echo 'PilotTHU rendered its first screen'
    exit 0
  fi
  sleep 3
done
echo 'PilotTHU did not render its first screen' >&2
exit 1
