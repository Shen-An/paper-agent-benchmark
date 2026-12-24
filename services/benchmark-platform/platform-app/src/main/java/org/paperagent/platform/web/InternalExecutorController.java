package org.paperagent.platform.web;

import org.paperagent.platform.domain.RunSummary;
import org.paperagent.platform.service.BenchmarkRunService;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/internal/v1/executor")
public class InternalExecutorController {
    private final BenchmarkRunService service;

    public InternalExecutorController(BenchmarkRunService service) {
        this.service = service;
    }

    @PostMapping("/runs/claim")
    public RunSummary.ClaimResponse claim(@RequestBody RunSummary.ClaimRequest request) {
        return service.claim(request);
    }

    @PostMapping("/runs/{runId}/heartbeat")
    public RunSummary.HeartbeatResponse heartbeat(@PathVariable String runId,
                                                  @RequestBody RunSummary.HeartbeatRequest request) {
        return service.heartbeat(runId, request);
    }

    @PostMapping("/runs/{runId}/results")
    public RunSummary.ResultsResponse results(@PathVariable String runId,
                                              @RequestBody RunSummary.ResultsSubmission request) {
        return service.submitResults(runId, request);
    }

    @PostMapping("/runs/{runId}/complete")
    public RunSummary.CompleteResponse complete(@PathVariable String runId,
                                                @RequestBody RunSummary.CompleteRequest request) {
        return service.complete(runId, request);
    }
}
