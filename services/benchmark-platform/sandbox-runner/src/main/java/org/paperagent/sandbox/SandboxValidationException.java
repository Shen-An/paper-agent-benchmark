package org.paperagent.sandbox;

/**
 * Raised before any sandbox container or named volume is created when the request,
 * image, corpus snapshot, bundle digest or runtime profile is invalid.
 */
public class SandboxValidationException extends IllegalArgumentException {

    private final SandboxErrorCode code;

    public SandboxValidationException(SandboxErrorCode code, String message) {
        super(code.name() + ": " + message);
        this.code = code;
    }

    public SandboxValidationException(SandboxErrorCode code, String message, Throwable cause) {
        super(code.name() + ": " + message, cause);
        this.code = code;
    }

    public SandboxErrorCode code() {
        return code;
    }
}
