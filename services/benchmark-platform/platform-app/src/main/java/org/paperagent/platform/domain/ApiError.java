package org.paperagent.platform.domain;

public record ApiError(int status, String code, String title, String detail, String requestId) {
}
