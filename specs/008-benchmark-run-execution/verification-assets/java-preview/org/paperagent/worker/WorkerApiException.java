package org.paperagent.worker;

/** Unified internal-executor API exception; never contains the worker token in its message. */
public class WorkerApiException extends RuntimeException {
    private final int status;
    private final String code;

    public WorkerApiException(int status, String code, String message) {
        super(message);
        this.status = status;
        this.code = code;
    }

    public WorkerApiException(int status, String code, String message, Throwable cause) {
        super(message, cause);
        this.status = status;
        this.code = code;
    }

    public int status() { return status; }
    public String code() { return code; }
}
