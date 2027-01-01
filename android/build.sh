#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
ANDROID_HOME="${ANDROID_HOME:-/opt/android-sdk}"
BUILD_TOOLS="${BUILD_TOOLS:-$ANDROID_HOME/build-tools/35.0.0}"
PLATFORM_JAR="$ANDROID_HOME/platforms/android-35/android.jar"

BUILD_DIR="$SCRIPT_DIR/build"
rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/gen" "$BUILD_DIR/obj" "$BUILD_DIR/dex" "$REPO_ROOT/download"
mkdir -p "$SCRIPT_DIR/res/mipmap-mdpi" "$SCRIPT_DIR/res/mipmap-hdpi" \
         "$SCRIPT_DIR/res/mipmap-xhdpi" "$SCRIPT_DIR/res/mipmap-xxhdpi" \
         "$SCRIPT_DIR/res/mipmap-xxxhdpi"

# Generate Android mipmap launcher icons from the repo's crisp 512px icon
python3 - <<PY
from PIL import Image
src = Image.open("$REPO_ROOT/icon-maskable-512.png").convert("RGBA")
sizes = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}
for folder, px in sizes.items():
    out = src.resize((px, px), Image.Resampling.LANCZOS)
    out.save(f"$SCRIPT_DIR/res/{folder}/ic_launcher.png", optimize=True)
PY

# 1. Compile Android resources
"$BUILD_TOOLS/aapt2" compile --dir "$SCRIPT_DIR/res" -o "$BUILD_DIR/res.zip"

# 2. Link resources + manifest + assets -> unsigned base APK + R.java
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
    "$BUILD_DIR/gen/com/medivault/family/R.java" \
    "$SCRIPT_DIR/src/com/medivault/family/SharedFileProvider.java" \
    "$SCRIPT_DIR/src/com/medivault/family/MainActivity.java"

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

# 7. Sign APK (ephemeral local debug key if user didn't supply MEDIVAULT_KEYSTORE)
KEYSTORE="${MEDIVAULT_KEYSTORE:-/tmp/medivault-debug.keystore}"
KS_PASS="${MEDIVAULT_KEYSTORE_PASS:-android}"
KS_ALIAS="${MEDIVAULT_KEY_ALIAS:-medivault}"

if [ ! -f "$KEYSTORE" ]; then
    keytool -genkeypair -v \
        -keystore "$KEYSTORE" \
        -alias "$KS_ALIAS" \
        -keyalg RSA -keysize 2048 -validity 10000 \
        -storepass "$KS_PASS" -keypass "$KS_PASS" \
        -dname "CN=MediVault, O=MediVault Family, C=EG" >/dev/null 2>&1
fi

"$BUILD_TOOLS/apksigner" sign \
    --ks "$KEYSTORE" \
    --ks-key-alias "$KS_ALIAS" \
    --ks-pass "pass:$KS_PASS" \
    --key-pass "pass:$KS_PASS" \
    --out "$REPO_ROOT/download/MediVault.apk" \
    "$BUILD_DIR/aligned.apk"

# 8. Verify signature
"$BUILD_TOOLS/apksigner" verify --verbose "$REPO_ROOT/download/MediVault.apk"
ls -lh "$REPO_ROOT/download/MediVault.apk"
