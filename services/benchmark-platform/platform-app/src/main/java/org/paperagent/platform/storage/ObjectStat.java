package org.paperagent.platform.storage;

public record ObjectStat(String key, long size, String contentType, String sha256) {}
