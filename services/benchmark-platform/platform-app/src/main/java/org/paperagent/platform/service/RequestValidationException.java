package org.paperagent.platform.service;

/** Pure validation exception; Wave 2b BenchmarkRunService catches and rethrows as ApiException(status, code, message). */
public class RequestValidationException extends IllegalArgumentException {
    private final int status;
    private final String code;

    public RequestValidationException(int status, String code, String message) {
        super(message);
        this.status = status;
        this.code = code;
    }

    public int status() { return status; }
    public String code() { return code; }
}
