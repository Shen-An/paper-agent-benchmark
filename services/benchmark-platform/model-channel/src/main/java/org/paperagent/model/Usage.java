package org.paperagent.model;

public record Usage(long promptTokens, long completionTokens, long totalTokens) {
}
