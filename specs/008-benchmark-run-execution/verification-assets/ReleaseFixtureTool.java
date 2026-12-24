import java.io.IOException;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.interfaces.ECPrivateKey;
import java.security.spec.ECFieldFp;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPublicKeySpec;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Zero-dependency Java 21 single-file tool for ES384 (P-384) release fixtures.
 * Canonicalization mirrors platform-app CanonicalJson.canonicalize (RFC 8785-like flat shapes).
 *
 * Usage:
 *   java ReleaseFixtureTool.java keygen <dir>
 *   java ReleaseFixtureTool.java write-manifest <outFile> <releaseId> <version> <bundleDigest64hex> <evalImageDigest64hex> [contractVersion]
 *   java ReleaseFixtureTool.java sign <privatePk8B64File> <manifestJsonFile>
 *   java ReleaseFixtureTool.java verify <publicX509B64File> <manifestJsonFile> <signature>
 */
public final class ReleaseFixtureTool {
    private static final String KEY_ID = "release-key-2026";
    private static final String SIGNATURE_ALGORITHM = "SHA384withECDSAinP1363Format";
    private static final String DEFAULT_CONTRACT_VERSION = "1.0";

    public static void main(String[] args) throws Exception {
        if (args.length == 0) {
            usage();
            System.exit(2);
        }
        switch (args[0]) {
            case "keygen" -> keygen(require(args, 1, "<dir>"));
            case "write-manifest" -> writeManifest(args);
            case "sign" -> sign(require(args, 1, "<privatePk8B64File>"), require(args, 2, "<manifestJsonFile>"));
            case "verify" -> verify(require(args, 1, "<publicX509B64File>"),
                    require(args, 2, "<manifestJsonFile>"), require(args, 3, "<signature>"));
            case "help" -> usage();
            default -> throw new IllegalArgumentException("unknown subcommand: " + args[0]);
        }
    }

    private static void usage() {
        System.err.println("Usage: java ReleaseFixtureTool.java <keygen|write-manifest|sign|verify> ...");
        System.err.println("  keygen <dir>");
        System.err.println("  write-manifest <outFile> <releaseId> <version> <bundleDigest64hex> <evalImageDigest64hex> [contractVersion]");
        System.err.println("  sign <privatePk8B64File> <manifestJsonFile>");
        System.err.println("  verify <publicX509B64File> <manifestJsonFile> <signature>");
    }

    private static String require(String[] args, int index, String label) {
        if (args.length <= index || args[index].isBlank()) throw new IllegalArgumentException("missing " + label);
        return args[index];
    }

    // ── keygen ──────────────────────────────────────────────────────────────

    private static void keygen(String dirArg) throws Exception {
        Path dir = Path.of(dirArg);
        Files.createDirectories(dir);
        Path privateFile = dir.resolve("release-p384-private.pk8.b64");
        Path publicFile = dir.resolve("release-p384-public.x509.b64");
        if (Files.exists(privateFile) || Files.exists(publicFile)) {
            System.err.println("Key files already exist; refusing to overwrite: " + dir);
            System.out.println(publicFile.toAbsolutePath());
            if (Files.exists(publicFile)) {
                byte[] der = Base64.getDecoder().decode(Files.readString(publicFile).trim());
                System.out.println("publicKeySha256=" + sha256Hex(der));
            }
            return;
        }
        KeyFactory factory = KeyFactory.getInstance("EC");
        var generator = java.security.KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp384r1"), new SecureRandom());
        var pair = generator.generateKeyPair();
        String privateB64 = Base64.getEncoder().encodeToString(pair.getPrivate().getEncoded());
        String publicB64 = Base64.getEncoder().encodeToString(pair.getPublic().getEncoded());
        Files.writeString(privateFile, privateB64 + "\n", StandardCharsets.UTF_8);
        Files.writeString(publicFile, publicB64 + "\n", StandardCharsets.UTF_8);
        Files.setPosixFilePermissions(privateFile, PosixFilePermissions.fromString("rw-------"));
        Files.setPosixFilePermissions(publicFile, PosixFilePermissions.fromString("rw-r--r--"));
        System.out.println("privateKey=" + privateFile.toAbsolutePath());
        System.out.println("publicKey=" + publicFile.toAbsolutePath());
        System.out.println("publicKeySha256=" + sha256Hex(pair.getPublic().getEncoded()));
        System.err.println("Set PAPER_AGENT_RELEASE_KEY_2026 to the contents of " + publicFile.toAbsolutePath());
    }

    // ── write-manifest ──────────────────────────────────────────────────────

    private static void writeManifest(String[] args) throws Exception {
        String outFile = require(args, 1, "<outFile>");
        String releaseId = require(args, 2, "<releaseId>");
        String version = require(args, 3, "<version>");
        String bundleDigest = require(args, 4, "<bundleDigest64hex>");
        String evalImageDigest = require(args, 5, "<evalImageDigest64hex>");
        String contractVersion = args.length > 6 && !args[6].isBlank()
                ? args[6]
                : System.getenv().getOrDefault("PAPER_AGENT_CONTRACT_VERSION", DEFAULT_CONTRACT_VERSION);
        if (!bundleDigest.matches("[0-9a-fA-F]{64}")) {
            throw new IllegalArgumentException("bundleDigest must be 64 hex chars");
        }
        if (!evalImageDigest.matches("[0-9a-fA-F]{64}")) {
            throw new IllegalArgumentException("evalImageDigest must be 64 hex chars (no sha256: prefix)");
        }
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("agentKey", "paper-agent");
        manifest.put("releaseId", releaseId);
        manifest.put("version", version);
        manifest.put("bundleDigest", bundleDigest.toLowerCase());
        manifest.put("evalImageDigest", evalImageDigest.toLowerCase());
        manifest.put("contractVersion", contractVersion);
        manifest.put("signingKeyId", KEY_ID);
        manifest.put("capabilities", List.of("QA", "CITATION_CHECK", "TASK"));
        String canonical = canonicalize(parseJson(canonicalize(manifest)));
        Files.writeString(Path.of(outFile), canonical + "\n", StandardCharsets.UTF_8);
        System.out.println(Path.of(outFile).toAbsolutePath());
        System.err.println("contractVersion=" + contractVersion + " signingKeyId=" + KEY_ID);
    }

    // ── sign ────────────────────────────────────────────────────────────────

    private static void sign(String privateFile, String manifestFile) throws Exception {
        byte[] pkcs8 = Base64.getDecoder().decode(Files.readString(Path.of(privateFile)).trim());
        PrivateKey privateKey = KeyFactory.getInstance("EC").generatePrivate(new PKCS8EncodedKeySpec(pkcs8));
        PublicKey publicKey = derivePublicKey((ECPrivateKey) privateKey);
        String canonical = canonicalize(parseJson(Files.readString(Path.of(manifestFile), StandardCharsets.UTF_8)));
        byte[] raw = signBytes(privateKey, canonical);
        if (raw.length != 96) throw new IllegalStateException("P1363 signature must be 96 bytes, got " + raw.length);
        Signature verifier = Signature.getInstance(SIGNATURE_ALGORITHM);
        verifier.initVerify(publicKey);
        verifier.update(canonical.getBytes(StandardCharsets.UTF_8));
        if (!verifier.verify(raw)) throw new IllegalStateException("local self-verify failed");
        System.err.println("canonicalSha256=" + sha256Hex(canonical.getBytes(StandardCharsets.UTF_8)));
        System.err.println("signatureBytes=" + raw.length + " algorithm=" + SIGNATURE_ALGORITHM + " selfVerify=true");
        System.out.println(Base64.getUrlEncoder().withoutPadding().encodeToString(raw));
    }

    private static byte[] signBytes(PrivateKey key, String canonical) throws Exception {
        Signature signer = Signature.getInstance(SIGNATURE_ALGORITHM);
        signer.initSign(key, new SecureRandom());
        signer.update(canonical.getBytes(StandardCharsets.UTF_8));
        return signer.sign();
    }

    // ── verify ──────────────────────────────────────────────────────────────

    private static void verify(String publicFile, String manifestFile, String signature) throws Exception {
        byte[] der = Base64.getDecoder().decode(Files.readString(Path.of(publicFile)).trim());
        PublicKey publicKey = KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(der));
        byte[] raw = Base64.getUrlDecoder().decode(signature);
        if (raw.length != 96) throw new IllegalArgumentException("P1363 signature must be 96 bytes, got " + raw.length);
        String canonical = canonicalize(parseJson(Files.readString(Path.of(manifestFile), StandardCharsets.UTF_8)));
        Signature verifier = Signature.getInstance(SIGNATURE_ALGORITHM);
        verifier.initVerify(publicKey);
        verifier.update(canonical.getBytes(StandardCharsets.UTF_8));
        boolean ok = verifier.verify(raw);
        System.out.println("verify=" + ok);
        if (!ok) System.exit(1);
    }

    /** Derive EC public key from private scalar via affine double-and-add on the curve. */
    private static PublicKey derivePublicKey(ECPrivateKey privateKey) throws Exception {
        ECParameterSpec spec = privateKey.getParams();
        BigInteger p = ((ECFieldFp) spec.getCurve().getField()).getP();
        BigInteger a = spec.getCurve().getA();
        BigInteger d = privateKey.getS();
        ECPoint point = scalarMultiply(d, spec.getGenerator(), p, a);
        if (point == null) throw new IllegalStateException("invalid EC private scalar");
        return KeyFactory.getInstance("EC").generatePublic(new ECPublicKeySpec(point, spec));
    }

    private static ECPoint scalarMultiply(BigInteger k, ECPoint base, BigInteger p, BigInteger a) {
        ECPoint result = null;
        ECPoint addend = base;
        BigInteger scalar = k;
        while (scalar.signum() > 0) {
            if (scalar.testBit(0)) result = pointAdd(result, addend, p, a);
            addend = pointAdd(addend, addend, p, a);
            scalar = scalar.shiftRight(1);
        }
        return result;
    }

    private static ECPoint pointAdd(ECPoint p1, ECPoint p2, BigInteger field, BigInteger a) {
        if (p1 == null) return p2;
        if (p2 == null) return p1;
        BigInteger lambda;
        if (p1.getAffineX().equals(p2.getAffineX())) {
            BigInteger ySum = p1.getAffineY().add(p2.getAffineY()).mod(field);
            if (ySum.signum() == 0) return null;
            BigInteger numerator = p1.getAffineX().multiply(p1.getAffineX()).multiply(BigInteger.valueOf(3)).add(a).mod(field);
            BigInteger denominator = p1.getAffineY().multiply(BigInteger.TWO).mod(field);
            lambda = numerator.multiply(denominator.modInverse(field)).mod(field);
        } else {
            BigInteger numerator = p2.getAffineY().subtract(p1.getAffineY()).mod(field);
            BigInteger denominator = p2.getAffineX().subtract(p1.getAffineX()).mod(field);
            lambda = numerator.multiply(denominator.modInverse(field)).mod(field);
        }
        BigInteger x3 = lambda.multiply(lambda).subtract(p1.getAffineX()).subtract(p2.getAffineX()).mod(field);
        BigInteger y3 = lambda.multiply(p1.getAffineX().subtract(x3)).subtract(p1.getAffineY()).mod(field);
        return new ECPoint(x3, y3);
    }

    private static String sha256Hex(byte[] bytes) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    // ── Canonical JSON (mirrors platform-app org.paperagent.platform.service.CanonicalJson) ──

    static String canonicalize(Object node) {
        StringBuilder out = new StringBuilder();
        appendCanonical(out, node);
        return out.toString();
    }

    @SuppressWarnings("unchecked")
    private static void appendCanonical(StringBuilder out, Object node) {
        if (node == null) {
            out.append("null");
        } else if (node instanceof Map<?, ?> map) {
            List<String> names = new ArrayList<>();
            for (Object key : map.keySet()) names.add(String.valueOf(key));
            names.sort(String::compareTo);
            out.append('{');
            for (int i = 0; i < names.size(); i++) {
                if (i > 0) out.append(',');
                appendString(out, names.get(i));
                out.append(':');
                appendCanonical(out, map.get(names.get(i)));
            }
            out.append('}');
        } else if (node instanceof List<?> list) {
            out.append('[');
            for (int i = 0; i < list.size(); i++) {
                if (i > 0) out.append(',');
                appendCanonical(out, list.get(i));
            }
            out.append(']');
        } else if (node instanceof String text) {
            appendString(out, text);
        } else if (node instanceof Boolean bool) {
            out.append(bool ? "true" : "false");
        } else if (node instanceof Number number) {
            BigDecimal value = new BigDecimal(number.toString()).stripTrailingZeros();
            if (value.scale() < 0) value = value.setScale(0);
            out.append(value.toPlainString());
        } else {
            throw new IllegalArgumentException("Unsupported JSON node type: " + node.getClass());
        }
    }

    private static void appendString(StringBuilder out, String value) {
        out.append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"' -> out.append("\\\"");
                case '\\' -> out.append("\\\\");
                case '\b' -> out.append("\\b");
                case '\f' -> out.append("\\f");
                case '\n' -> out.append("\\n");
                case '\r' -> out.append("\\r");
                case '\t' -> out.append("\\t");
                default -> {
                    if (c < 0x20) out.append(String.format("\\u%04x", (int) c));
                    else out.append(c);
                }
            }
        }
        out.append('"');
    }

    // ── Minimal strict JSON parser (JDK-only) ────────────────────────────────

    static Object parseJson(String text) {
        Parser parser = new Parser(text);
        Object value = parser.parseValue();
        parser.skipWhitespace();
        if (parser.pos != parser.input.length()) throw new IllegalArgumentException("trailing content at " + parser.pos);
        return value;
    }

    private static final class Parser {
        private final String input;
        private int pos;

        Parser(String input) { this.input = input; }

        Object parseValue() {
            skipWhitespace();
            if (pos >= input.length()) throw new IllegalArgumentException("unexpected end of JSON");
            char c = input.charAt(pos);
            return switch (c) {
                case '{' -> parseObject();
                case '[' -> parseArray();
                case '"' -> parseString();
                case 't' -> literal("true", Boolean.TRUE);
                case 'f' -> literal("false", Boolean.FALSE);
                case 'n' -> literal("null", null);
                default -> {
                    if (c == '-' || (c >= '0' && c <= '9')) yield parseNumber();
                    throw new IllegalArgumentException("invalid JSON char '" + c + "' at " + pos);
                }
            };
        }

        private Object literal(String token, Object value) {
            if (!input.startsWith(token, pos)) throw new IllegalArgumentException("invalid literal at " + pos);
            pos += token.length();
            return value;
        }

        private Map<String, Object> parseObject() {
            pos++; // {
            Map<String, Object> map = new LinkedHashMap<>();
            skipWhitespace();
            if (pos < input.length() && input.charAt(pos) == '}') { pos++; return map; }
            while (true) {
                skipWhitespace();
                String key = parseString();
                skipWhitespace();
                expect(':');
                map.put(key, parseValue());
                skipWhitespace();
                char c = nextChar();
                if (c == '}') return map;
                if (c != ',') throw new IllegalArgumentException("expected ',' or '}' at " + (pos - 1));
            }
        }

        private List<Object> parseArray() {
            pos++; // [
            List<Object> list = new ArrayList<>();
            skipWhitespace();
            if (pos < input.length() && input.charAt(pos) == ']') { pos++; return list; }
            while (true) {
                list.add(parseValue());
                skipWhitespace();
                char c = nextChar();
                if (c == ']') return list;
                if (c != ',') throw new IllegalArgumentException("expected ',' or ']' at " + (pos - 1));
            }
        }

        private String parseString() {
            expect('"');
            StringBuilder out = new StringBuilder();
            while (true) {
                char c = nextChar();
                if (c == '"') return out.toString();
                if (c == '\\') {
                    char escape = nextChar();
                    switch (escape) {
                        case '"' -> out.append('"');
                        case '\\' -> out.append('\\');
                        case '/' -> out.append('/');
                        case 'b' -> out.append('\b');
                        case 'f' -> out.append('\f');
                        case 'n' -> out.append('\n');
                        case 'r' -> out.append('\r');
                        case 't' -> out.append('\t');
                        case 'u' -> {
                            if (pos + 4 > input.length()) throw new IllegalArgumentException("bad unicode escape");
                            out.append((char) Integer.parseInt(input.substring(pos, pos + 4), 16));
                            pos += 4;
                        }
                        default -> throw new IllegalArgumentException("bad escape \\" + escape);
                    }
                } else {
                    out.append(c);
                }
            }
        }

        private BigDecimal parseNumber() {
            int start = pos;
            if (input.charAt(pos) == '-') pos++;
            while (pos < input.length() && Character.isDigit(input.charAt(pos))) pos++;
            if (pos < input.length() && input.charAt(pos) == '.') {
                pos++;
                while (pos < input.length() && Character.isDigit(input.charAt(pos))) pos++;
            }
            if (pos < input.length() && (input.charAt(pos) == 'e' || input.charAt(pos) == 'E')) {
                pos++;
                if (pos < input.length() && (input.charAt(pos) == '+' || input.charAt(pos) == '-')) pos++;
                while (pos < input.length() && Character.isDigit(input.charAt(pos))) pos++;
            }
            return new BigDecimal(input.substring(start, pos));
        }

        private void skipWhitespace() {
            while (pos < input.length() && Character.isWhitespace(input.charAt(pos))) pos++;
        }

        private void expect(char c) {
            if (pos >= input.length() || input.charAt(pos) != c) {
                throw new IllegalArgumentException("expected '" + c + "' at " + pos);
            }
            pos++;
        }

        private char nextChar() {
            if (pos >= input.length()) throw new IllegalArgumentException("unexpected end of JSON");
            return input.charAt(pos++);
        }
    }
}
