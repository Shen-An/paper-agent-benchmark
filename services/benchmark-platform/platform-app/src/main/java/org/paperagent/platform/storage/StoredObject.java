package org.paperagent.platform.storage;

public record StoredObject(String key, byte[] bytes, String contentType, String sha256, long size) {}
