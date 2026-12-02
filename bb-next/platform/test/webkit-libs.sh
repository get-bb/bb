#!/bin/sh
# Makes Playwright's WebKit (build 2311) run on an Ubuntu that lacks some of its libraries,
# without root: downloads the packages, unpacks them into ~/.cache/bb-next-webkit-libs, and
# writes a launcher there that test/browsers.ts uses. It draws on the CPU (llvmpipe).
set -eu
DIR="$HOME/.cache/bb-next-webkit-libs"
mkdir -p "$DIR/debs" && cd "$DIR/debs"
apt-get download libwoff1 libevent-2.1-7t64 libgstreamer-plugins-base1.0-0 \
  libgstreamer-gl1.0-0 libgstreamer-plugins-bad1.0-0 libgstreamer-plugins-extra1.0-0 \
  libwebpdemux2 libavif16 libharfbuzz-icu0 libenchant-2-2 libhyphen0 libwayland-server0 \
  liborc-0.4-0t64 libgav1-2 libyuv0 libegl1 libgles2 libxkbcommon-x11-0 libabsl20260107 \
  libegl-mesa0 libgbm1 mesa-libgallium libglvnd0 libwayland-client0 libdrm2 libxshmfence1 \
  libllvm21
for deb in *.deb; do dpkg -x "$deb" "$DIR/root"; done
cat > "$DIR/webkit.sh" <<'LAUNCHER'
#!/bin/sh
HERE="$(dirname "$(readlink -f "$0")")"
WK="${BB_NEXT_WEBKIT_BUILD:-$HOME/.cache/ms-playwright/webkit-2311}/minibrowser-wpe"
LIBS="$HERE/root/usr/lib/x86_64-linux-gnu"
export WEBKIT_EXEC_PATH="$WK/bin"
export WEBKIT_INJECTED_BUNDLE_PATH="$WK/lib"
export WEBKIT_INSPECTOR_RESOURCES_PATH="$WK/share"
export LD_LIBRARY_PATH="$WK/lib:$WK/sys/lib:$LIBS"
export WEBKIT_FORCE_COMPLEX_TEXT=1
export LIBGL_ALWAYS_SOFTWARE=1
export GALLIUM_DRIVER=llvmpipe
export __EGL_VENDOR_LIBRARY_DIRS="$HERE/root/usr/share/glvnd/egl_vendor.d"
export LIBGL_DRIVERS_PATH="$LIBS/dri"
export GBM_BACKENDS_PATH="$LIBS/gbm"
exec "$WK/bin/MiniBrowser" "$@"
LAUNCHER
chmod +x "$DIR/webkit.sh"
echo "WebKit launcher: $DIR/webkit.sh"
