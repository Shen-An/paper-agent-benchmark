package org.paperagent.worker;

/** Signal to stop all local work on a run immediately: epoch advanced or run reached terminal state. */
public class StaleExecutionEpochException extends WorkerApiException {
    public StaleExecutionEpochException(int status, String code, String message) {
        super(status, code, message);
    }
}
