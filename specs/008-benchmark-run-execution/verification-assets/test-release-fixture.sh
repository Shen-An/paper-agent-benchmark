#!/usr/bin/env bash
# Self-verification for ReleaseFixtureTool.java (ES384 P-384 + CanonicalJson parity).
# Run from anywhere: bash specs/008-benchmark-run-execution/verification-assets/test-release-fixture.sh
set -euo pipefail

source /home/shenan/.local/tools/env.sh
ASSETS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TOOL="${ASSETS_DIR}/ReleaseFixtureTool.java"
TMP="$(mktemp -d "${HOME}/pa-008-release-fixture-XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

echo "[1/5] keygen P-384"
java "$TOOL" keygen "${TMP}/keys"
PRIV="${TMP}/keys/release-p384-private.pk8.b64"
PUB="${TMP}/keys/release-p384-public.x509.b64"
test -f "$PRIV" && test -f "$PUB"
PERM="$(stat -c %a "$PRIV")"
test "$PERM" = "600" || { echo "private key permission $PERM != 600"; exit 1; }
# Idempotency: second keygen must not overwrite.
PUB_SHA_BEFORE="$(sha256sum "$PUB" | cut -d' ' -f1)"
java "$TOOL" keygen "${TMP}/keys" >/dev/null
PUB_SHA_AFTER="$(sha256sum "$PUB" | cut -d' ' -f1)"
test "$PUB_SHA_BEFORE" = "$PUB_SHA_AFTER"

echo "[2/5] write-manifest (default contractVersion 1.0)"
BUNDLE="$(printf 'bundle-%s' 'a' | sha256sum | cut -d' ' -f1)"
IMAGE="$(printf 'image-%s' 'b' | sha256sum | cut -d' ' -f1)"
MANIFEST="${TMP}/manifest.json"
java "$TOOL" write-manifest "$MANIFEST" "paper-agent@0.4.2-e2e" "0.4.2-e2e" "$BUNDLE" "$IMAGE" >/dev/null
grep -q '"contractVersion":"1.0"' "$MANIFEST"
grep -q '"signingKeyId":"release-key-2026"' "$MANIFEST"
grep -q '"capabilities":\["QA","CITATION_CHECK","TASK"\]' "$MANIFEST"

echo "[3/5] sign + local self-verify"
SIG="$(java "$TOOL" sign "$PRIV" "$MANIFEST" 2>"${TMP}/sign.err")"
echo "  $(cat "${TMP}/sign.err")"
java "$TOOL" verify "$PUB" "$MANIFEST" "$SIG"

echo "[4/5] ReleaseSignatureVerifier-equivalent verifier + tamper rejection"
cat > "${TMP}/VerifyLikePlatform.java" <<'JAVAEOF'
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyFactory;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;

public class VerifyLikePlatform {
    static boolean verify(String publicB64, String manifestText, String signature) throws Exception {
        byte[] der = Base64.getDecoder().decode(publicB64.trim());
        PublicKey key = KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(der));
        byte[] raw = Base64.getUrlDecoder().decode(signature);
        if (raw.length != 96) throw new AssertionError("P1363 signature must be 96 bytes, got " + raw.length);
        String canonical = ReleaseFixtureTool.canonicalize(ReleaseFixtureTool.parseJson(manifestText));
        Signature verifier = Signature.getInstance("SHA384withECDSAinP1363Format");
        verifier.initVerify(key);
        verifier.update(canonical.getBytes(StandardCharsets.UTF_8));
        return verifier.verify(raw);
    }

    public static void main(String[] args) throws Exception {
        String pub = Files.readString(Path.of(args[0]));
        String manifest = Files.readString(Path.of(args[1]));
        String signature = args[2];
        if (!verify(pub, manifest, signature)) throw new AssertionError("valid signature rejected");
        System.out.println("validSignature=true");
        String tampered = manifest.replace("0.4.2-e2e", "0.4.3-tampered");
        if (tampered.equals(manifest)) throw new AssertionError("tamper target not found");
        if (verify(pub, tampered, signature)) throw new AssertionError("tampered signature accepted");
        System.out.println("tamperedSignature=false");
        String extra = manifest.replace("\"QA\"", "\"QA_TAMPERED\"");
        if (verify(pub, extra, signature)) throw new AssertionError("capability tamper accepted");
        System.out.println("capabilityTamper=false");
    }
}
JAVAEOF
javac -cp "$ASSETS_DIR" -d "$TMP" "${TMP}/VerifyLikePlatform.java"
java -cp "${TMP}:${ASSETS_DIR}" VerifyLikePlatform "$PUB" "$MANIFEST" "$SIG"

echo "[5/5] optional parity with platform-app CanonicalJson (read-only)"
CLASSES="/home/shenan/github/paper-agent-benchmark/services/benchmark-platform/platform-app/target/classes"
if [ -d "$CLASSES" ] && [ -f "$CLASSES/org/paperagent/platform/service/CanonicalJson.class" ]; then
  JACKSON_CP="$(find "${HOME}/.m2/repository/tools/jackson" -name '*.jar' 2>/dev/null | tr '\n' ':')$(find "${HOME}/.m2/repository/com/fasterxml/jackson/core/jackson-annotations" -name '*.jar' 2>/dev/null | tr '\n' ':')"
  if [ -n "$JACKSON_CP" ]; then
    cat > "${TMP}/CanonicalParity.java" <<'JAVAEOF'
import java.nio.file.Files;
import java.nio.file.Path;
import tools.jackson.databind.ObjectMapper;
import org.paperagent.platform.service.CanonicalJson;

public class CanonicalParity {
    public static void main(String[] args) throws Exception {
        String manifest = Files.readString(Path.of(args[0]));
        String platform = CanonicalJson.canonicalize(new ObjectMapper().readTree(manifest));
        String tool = ReleaseFixtureTool.canonicalize(ReleaseFixtureTool.parseJson(manifest));
        if (!platform.equals(tool)) {
            System.err.println("PLATFORM=" + platform);
            System.err.println("TOOL=" + tool);
            throw new AssertionError("CanonicalJson mismatch");
        }
        System.out.println("canonicalJsonParity=true");
    }
}
JAVAEOF
    javac -cp "${CLASSES}:${JACKSON_CP}:${ASSETS_DIR}" -d "$TMP" "${TMP}/CanonicalParity.java" 2>/dev/null
    java -cp "${TMP}:${CLASSES}:${JACKSON_CP}:${ASSETS_DIR}" CanonicalParity "$MANIFEST"
  else
    echo "  skipped: Jackson jars not found in ~/.m2"
  fi
else
  echo "  skipped: platform-app/target/classes not compiled (read-only check)"
fi

echo "ALL RELEASE FIXTURE CHECKS PASSED"
