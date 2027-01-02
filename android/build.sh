#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
ANDROID_HOME="${ANDROID_HOME:-/opt/android-sdk}"
BUILD_TOOLS="${BUILD_TOOLS:-$ANDROID_HOME/build-tools/35.0.0}"
PLATFORM_JAR="$ANDROID_HOME/platforms/android-35/android.jar"

BUILD_DIR="$SCRIPT_DIR/build"
WWW_DIR="$SCRIPT_DIR/assets/www"
rm -rf "$BUILD_DIR" "$WWW_DIR"
mkdir -p "$BUILD_DIR/gen" "$BUILD_DIR/obj" "$BUILD_DIR/dex" "$WWW_DIR" "$REPO_ROOT/download"
mkdir -p "$SCRIPT_DIR/res/mipmap-mdpi" "$SCRIPT_DIR/res/mipmap-hdpi" \
         "$SCRIPT_DIR/res/mipmap-xhdpi" "$SCRIPT_DIR/res/mipmap-xxhdpi" \
         "$SCRIPT_DIR/res/mipmap-xxxhdpi"

# Bundle ALL web app files directly inside the APK for 100% offline launch & zero URL bar!
for f in index.html styles.css app.js alarms.js pdf.js store.js utils.js i18n.js \
         manifest.json sw.js icon-192.png icon-512.png icon-maskable-192.png \
         icon-maskable-512.png apple-touch-icon.png; do
  cp "$REPO_ROOT/$f" "$WWW_DIR/$f"
done

# Generate Android mipmap launcher icons from the crisp 512px maskable icon
python3 - <<PY
from PIL import Image
src = Image.open("$REPO_ROOT/icon-maskable-512.png").convert("RGBA")
sizes = {"mipmap-mdpi": 48, "mipmap-hdpi": 72, "mipmap-xhdpi": 96, "mipmap-xxhdpi": 144, "mipmap-xxxhdpi": 192}
for folder, px in sizes.items():
    src.resize((px, px), Image.Resampling.LANCZOS).save(f"$SCRIPT_DIR/res/{folder}/ic_launcher.png", optimize=True)
PY

# 1. Compile resources
"$BUILD_TOOLS/aapt2" compile --dir "$SCRIPT_DIR/res" -o "$BUILD_DIR/res.zip"

# 2. Link resources + manifest + bundled www assets
"$BUILD_TOOLS/aapt2" link \
    -o "$BUILD_DIR/base.apk" \
    -I "$PLATFORM_JAR" \
    --manifest "$SCRIPT_DIR/AndroidManifest.xml" \
    -A "$SCRIPT_DIR/assets" \
    --java "$BUILD_DIR/gen" \
    "$BUILD_DIR/res.zip"

# 3. Compile Java sources
javac --release 11 \
    -cp "$PLATFORM_JAR" \
    -d "$BUILD_DIR/obj" \
    $(find "$BUILD_DIR/gen" "$SCRIPT_DIR/src" -name '*.java')

# 4. Dex bytecode
"$BUILD_TOOLS/d8" \
    --min-api 24 \
    --lib "$PLATFORM_JAR" \
    --output "$BUILD_DIR/dex" \
    $(find "$BUILD_DIR/obj" -name '*.class')

# 5. Package classes.dex into APK
cp "$BUILD_DIR/base.apk" "$BUILD_DIR/unsigned.apk"
(cd "$BUILD_DIR/dex" && zip -q "$BUILD_DIR/unsigned.apk" classes.dex)

# 6. Align APK
"$BUILD_TOOLS/zipalign" -f 4 "$BUILD_DIR/unsigned.apk" "$BUILD_DIR/aligned.apk"

# 7. Sign APK (ephemeral debug key if MEDIVAULT_KEYSTORE not supplied)
KEYSTORE="${MEDIVAULT_KEYSTORE:-/tmp/doctorhouse-release.keystore}"
KS_PASS="${MEDIVAULT_KEYSTORE_PASS:-android}"
KS_ALIAS="${MEDIVAULT_KEYSTORE_ALIAS:-doctorhouse}"

if [ ! -f "$KEYSTORE" ]; then
    keytool -genkeypair -v \
        -keystore "$KEYSTORE" \
        -alias "$KS_ALIAS" \
        -keyalg RSA -keysize 2048 -validity 10000 \
        -storepass "$KS_PASS" -keypass "$KS_PASS" \
        -dname "CN=Doctor House, O=Doctor House App, C=EG" >/dev/null 2>&1
fi

"$BUILD_TOOLS/apksigner" sign \
    --ks "$KEYSTORE" \
    --ks-key-alias "$KS_ALIAS" \
    --ks-pass "pass:$KS_PASS" \
    --key-pass "pass:$KS_PASS" \
    --out "$REPO_ROOT/download/Doctor-House.apk" \
    "$BUILD_DIR/aligned.apk"

# Keep backward-compatible copy at legacy URL path too
cp "$REPO_ROOT/download/Doctor-House.apk" "$REPO_ROOT/download/MediVault.apk"
rm -f "$REPO_ROOT/download/"*.idsig

# 8. Verify signature
"$BUILD_TOOLS/apksigner" verify --verbose "$REPO_ROOT/download/Doctor-House.apk"
ls -lh "$REPO_ROOT/download/Doctor-House.apk"
