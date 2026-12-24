package org.paperagent.model;

/** Domain exception for model deployment, runtime profile and channel errors.
 *  Messages must never contain API keys, Authorization headers or channel tokens. */
public class ModelChannelException extends RuntimeException {
    private final int httpStatus;
    private final String code;

    public ModelChannelException(int httpStatus, String code, String message) {
        super(message);
        this.httpStatus = httpStatus;
        this.code = code;
    }

    public int httpStatus() { return httpStatus; }
    public String code() { return code; }
}
