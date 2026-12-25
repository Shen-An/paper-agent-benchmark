package org.paperagent.platform.web;

import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import org.paperagent.platform.security.RsiTokenAuthorizationInterceptor;
import org.paperagent.platform.security.RsiTokenService;
import org.paperagent.platform.service.RsiExperimentService;
import org.springframework.http.ResponseEntity;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.bind.annotation.RestController;

/** Internal RSI endpoints, guarded by RsiTokenAuthorizationInterceptor (rsitok HMAC tokens only). */
@RestController
@RequestMapping("/internal/v1/rsi")
public class InternalRsiController {
    private final RsiExperimentService service;
    private final org.paperagent.platform.service.RsiBundleService bundleService;

    public InternalRsiController(RsiExperimentService service,
                                 org.paperagent.platform.service.RsiBundleService bundleService) {
        this.service = service;
        this.bundleService = bundleService;
    }

    @PostMapping(value = "/bundles", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<Map<String, Object>> uploadBundle(@RequestParam("experimentId") String experimentId,
                                                            @RequestParam(value = "bundle", required = false) MultipartFile bundle,
                                                            @RequestParam(value = "parentCandidateVersion", required = false) String parentCandidateVersion,
                                                            HttpServletRequest request) {
        org.paperagent.platform.service.RsiBundleService.BundleUploadResult outcome =
                bundleService.upload(experimentId, parentCandidateVersion, bundle, auth(request));
        return ResponseEntity.status(outcome.created() ? 201 : 200).body(outcome.body());
    }

    private static RsiTokenService.RsiAuth auth(HttpServletRequest request) {
        Object value = request.getAttribute(RsiTokenAuthorizationInterceptor.AUTH_ATTRIBUTE);
        if (value instanceof RsiTokenService.RsiAuth auth) return auth;
        throw new ApiException(401, "UNAUTHENTICATED", "缺少 RSI 认证上下文");
    }

    @GetMapping("/experiments/{id}")
    public Map<String, Object> getExperiment(@PathVariable String id, HttpServletRequest request) {
        return service.internalGetExperiment(id, auth(request));
    }

    @GetMapping("/queue")
    public Map<String, Object> queue(HttpServletRequest request) {
        return service.queue(auth(request));
    }

    @GetMapping("/experiments/{id}/runs")
    public Map<String, Object> listRuns(@PathVariable String id,
                                        @RequestParam(required = false) String runPurpose,
                                        @RequestParam(required = false) Integer rsiRoundNo,
                                        @RequestParam(required = false) Integer limit,
                                        @RequestParam(required = false) String cursor,
                                        HttpServletRequest request) {
        return service.internalListRuns(id, runPurpose, rsiRoundNo, limit, cursor, auth(request));
    }

    @PostMapping("/experiments/{id}/rounds")
    public ResponseEntity<Map<String, Object>> registerRound(@PathVariable String id,
                                                             @RequestBody Map<String, Object> body,
                                                             HttpServletRequest request) {
        RsiExperimentService.RoundOutcome outcome = service.registerRound(id, body, auth(request));
        return ResponseEntity.status(outcome.created() ? 201 : 200).body(outcome.view());
    }

    @PostMapping("/experiments/{id}/status")
    public Map<String, Object> status(@PathVariable String id,
                                      @RequestBody Map<String, Object> body,
                                      HttpServletRequest request) {
        return service.transitionStatus(id, body, auth(request));
    }

    @PostMapping("/runs")
    public ResponseEntity<Map<String, Object>> acceptRun(@RequestBody Map<String, Object> body,
                                                         HttpServletRequest request) {
        RsiExperimentService.RunCreateOutcome outcome = service.acceptRun(body, auth(request));
        return ResponseEntity.status(outcome.created() ? 202 : 200).body(outcome.view());
    }

    @PostMapping("/experiments/{id}/rounds/persist")
    public Map<String, Object> persistRound(@PathVariable String id,
                                            @RequestBody Map<String, Object> body,
                                            HttpServletRequest request) {
        return service.persistRound(id, body, auth(request));
    }

    @PostMapping("/experiments/{id}/finalize")
    public Map<String, Object> finalizeExperiment(@PathVariable String id,
                                                  @RequestBody Map<String, Object> body,
                                                  HttpServletRequest request) {
        return service.finalizeExperiment(id, body, auth(request));
    }

    @GetMapping("/runs/{runId}")
    public Map<String, Object> runDetail(@PathVariable String runId, HttpServletRequest request) {
        return service.internalRunDetail(runId, auth(request));
    }

    @GetMapping("/runs/{runId}/comparison")
    public Map<String, Object> comparison(@PathVariable String runId, HttpServletRequest request) {
        return service.comparison(runId, auth(request));
    }

    @GetMapping("/runs/{runId}/results/{resultId}/evidence/{evidenceId}")
    public ResponseEntity<byte[]> evidence(@PathVariable String runId, @PathVariable String resultId,
                                           @PathVariable String evidenceId, HttpServletRequest request) {
        return service.evidence(runId, resultId, evidenceId, auth(request));
    }
}
