package org.paperagent.model;

/** Unified model port contract (data-model.md ModelCompletionRequest / ModelCompletionResponse). */
public interface ModelPort {
    ModelCompletionResponse complete(ModelCompletionRequest request);
}
