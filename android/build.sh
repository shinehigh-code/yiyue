#!/usr/bin/env bash
# 构建亿阅 Android 版 APK（不依赖 Gradle，只用 aapt2 + javac + d8 + apksigner）
# 页面真源为仓库根目录的 app/index.html（与 Windows 版共用同一份页面）。
#
# 需要环境变量：
#   JAVA_HOME     JDK 17
#   ANDROID_JAR   platform 的 android.jar（如 platform-34/android.jar）
#   BUILD_TOOLS   build-tools 目录（如 build-tools/34.0.0，含 aapt2/zipalign/lib/d8.jar）
#
# 用法：JAVA_HOME=... ANDROID_JAR=... BUILD_TOOLS=... bash android/build.sh
set -e

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
cd "$HERE"

: "${JAVA_HOME:?请设置 JAVA_HOME}"
: "${ANDROID_JAR:?请设置 ANDROID_JAR}"
: "${BUILD_TOOLS:?请设置 BUILD_TOOLS}"

JAVA="$JAVA_HOME/bin/java"
JAVAC="$JAVA_HOME/bin/javac"
KEYTOOL="$JAVA_HOME/bin/keytool"
AAPT2="$BUILD_TOOLS/aapt2"
ZIPALIGN="$BUILD_TOOLS/zipalign"
D8_JAR="$BUILD_TOOLS/lib/d8.jar"
SIGNER_JAR="$BUILD_TOOLS/lib/apksigner.jar"

# Windows 下这些工具带 .exe 后缀
[ -f "$JAVA.exe" ] && { JAVA="$JAVA.exe"; JAVAC="$JAVAC.exe"; KEYTOOL="$KEYTOOL.exe"; }
[ -f "$AAPT2.exe" ] && { AAPT2="$AAPT2.exe"; ZIPALIGN="$ZIPALIGN.exe"; }

# ---- 版本号（v3.0.0 = 30 / 3.0.0）----
VER_CODE="${VER_CODE:-30}"
VER_NAME="${VER_NAME:-3.0.0}"

rm -rf out
mkdir -p out/gen out/classes out/dex assets
cp "$REPO/app/index.html" assets/index.html

echo "== 编译资源 =="
"$AAPT2" compile --dir res -o out/res.zip

echo "== 链接资源 =="
"$AAPT2" link \
  -o out/base.apk \
  -I "$ANDROID_JAR" \
  --manifest AndroidManifest.xml \
  -R out/res.zip \
  -A assets \
  --java out/gen \
  --min-sdk-version 23 \
  --target-sdk-version 34 \
  --version-code "$VER_CODE" \
  --version-name "$VER_NAME" \
  --auto-add-overlay

echo "== 编译 Java =="
find src out/gen -name '*.java' > out/sources.txt
"$JAVAC" -encoding UTF-8 -nowarn -source 8 -target 8 \
  -bootclasspath "$ANDROID_JAR" -classpath "$ANDROID_JAR" \
  -d out/classes @out/sources.txt

echo "== dex =="
find out/classes -name '*.class' > out/classes.txt
"$JAVA" -cp "$D8_JAR" com.android.tools.r8.D8 \
  --lib "$ANDROID_JAR" --min-api 23 --output out/dex $(cat out/classes.txt)

echo "== 组装 =="
PY="$(command -v python3 || command -v python || command -v py)"
"$PY" - <<'PY'
import zipfile
with zipfile.ZipFile('out/base.apk', 'a', zipfile.ZIP_DEFLATED) as z:
    z.write('out/dex/classes.dex', 'classes.dex')
PY

echo "== 对齐 + 签名 =="
"$ZIPALIGN" -f -p 4 out/base.apk out/aligned.apk

KS="${YIYUE_KEYSTORE:-$HERE/debug.keystore}"
if [ ! -f "$KS" ]; then
  "$KEYTOOL" -genkeypair -keystore "$KS" -storepass android -keypass android \
    -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10950 \
    -dname "CN=Yiyue Debug,O=Yiyue,C=CN"
fi
mkdir -p "$REPO/dist"
OUT="$REPO/dist/Yiyue-${VER_NAME}-Android.apk"
"$JAVA" -jar "$SIGNER_JAR" sign --ks "$KS" --ks-pass pass:android --key-pass pass:android \
  --min-sdk-version 23 --out "$OUT" out/aligned.apk
rm -f "$OUT.idsig"

echo "== 完成 =="
ls -lh "$OUT"
