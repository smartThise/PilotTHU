#!/usr/bin/env bash
set -euo pipefail

target=${1:?Pass aarch64 or x86_64}
case "$target" in
  aarch64) abi=arm64-v8a; triple=aarch64-linux-android ;;
  x86_64) abi=x86_64; triple=x86_64-linux-android ;;
  *) echo "Unsupported Android runtime architecture: $target" >&2; exit 1 ;;
esac
case "$(uname -s)" in
  Linux) host=linux-x86_64 ;;
  Darwin) host=darwin-x86_64 ;;
  *) echo "Build the Android runtime on Linux or macOS" >&2; exit 1 ;;
esac
root=$(cd "$(dirname "$0")/.." && pwd)
cache=${PILOT_ANDROID_NODE_CACHE:-"$root/.cargo-target/android-shared-runtime"}
toolchain="${NDK_HOME:?Set NDK_HOME to the Android NDK}/toolchains/llvm/prebuilt/$host"
version=24.22.1-0
node_version=${version%-*}
digest=d6fd9f610fe5d81fede8f0d400c5a62723247725a19831835f15abf4f0604250
zip="$cache/node-android.zip"
mkdir -p "$cache"
if [ ! -f "$zip" ]; then
  curl --fail --location --silent --show-error --retry 2 \
    --output "$zip.partial" "https://github.com/fogtape/nodejs-mobile/releases/download/v$version/nodejs-mobile-android-$version.zip"
  mv "$zip.partial" "$zip"
fi
printf '%s  %s\n' "$digest" "$zip" | shasum -a 256 -c
native="$root/src-tauri/gen/android/app/src/main/jniLibs/$abi"
mkdir -p "$native"
unzip -p "$zip" "bin/$abi/libnode.so" > "$native/libnode.so"
cp "$toolchain/sysroot/usr/lib/$triple/libc++_shared.so" "$native/libc++_shared.so"
"$toolchain/bin/${triple}26-clang++" -fPIE -pie -Wl,-z,max-page-size=16384 -Wl,-rpath,'$ORIGIN' \
  "$root/src-tauri/android-node-main.cpp" -L"$native" -lnode -o "$native/libpilot_node.so"

notices="$root/src-tauri/gen/android/app/src/main/assets/pilot_notices"
mkdir -p "$notices"
if [ ! -f "$cache/NODE-LICENSE" ]; then
  curl --fail --location --silent --show-error --retry 2 \
    --output "$cache/NODE-LICENSE.partial" "https://raw.githubusercontent.com/nodejs/node/v$node_version/LICENSE"
  mv "$cache/NODE-LICENSE.partial" "$cache/NODE-LICENSE"
fi
printf '%s  %s\n' 5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace "$cache/NODE-LICENSE" | shasum -a 256 -c
cp "$cache/NODE-LICENSE" "$notices/Node.js.txt"
cp "$NDK_HOME/NOTICE.toolchain" "$notices/Android-NDK-toolchain.txt"
