package org.paperagent.worker;

import java.time.Duration;
import java.util.concurrent.CountDownLatch;
import org.paperagent.model.ChannelTokenRegistry;
import org.paperagent.model.LocalEndpointModelPort;
import org.paperagent.model.ModelRelayServer;
import org.paperagent.sandbox.SandboxRunner;
import org.paperagent.sandbox.SandboxRunnerConfig;

/** Standalone entry point for the cloud benchmark execution worker (no Spring, no MySQL). */
public final class BenchmarkWorkerMain {
    private BenchmarkWorkerMain() {}

    public static void main(String[] args) throws Exception {
        final WorkerConfig config;
        try {
            config = WorkerConfig.fromEnvironment();
        } catch (IllegalArgumentException ex) {
            System.err.println("benchmark-worker: invalid configuration: " + ex.getMessage());
            System.exit(1);
            return;
        }
        if (config.workerToken() == null || config.workerToken().isBlank()) {
            System.err.println("benchmark-worker: PAPER_AGENT_WORKER_TOKEN is required and must not be empty");
            System.exit(1);
        }
        ChannelTokenRegistry registry = new ChannelTokenRegistry();
        LocalEndpointModelPort modelPort = new LocalEndpointModelPort(config.modelAllowedHosts(), Duration.ofSeconds(120));
        ModelRelayServer relay = new ModelRelayServer(config.modelRelayBindHost(), config.modelRelayPort(), registry, modelPort);
        relay.start();
        System.out.println("benchmark-worker: ModelRelayServer listening on port " + relay.port());

        WorkerS3EvidenceUploader uploader = new WorkerS3EvidenceUploader(config);
        SandboxRunnerConfig sandboxConfig;
        try {
            sandboxConfig = SandboxRunnerConfig.builder()
                    .sandboxImageRef(config.sandboxImageRef())
                    .sandboxNetwork(config.sandboxNetwork())
                    .corpusStoreDir(config.corpusStoreDir())
                    .corpusStoreHostDir(config.corpusStoreHostDir())
                    .bundleStoreHostDir(config.bundleStoreHostDir())
                    .maxConcurrentSandboxes(config.maxConcurrentSandboxes())
                    .artifactCollectDir(config.artifactCollectDir())
                    .build();
        } catch (IllegalArgumentException ex) {
            relay.stop(0);
            modelPort.close();
            uploader.close();
            System.err.println("benchmark-worker: invalid sandbox configuration: " + ex.getMessage());
            System.exit(1);
            return;
        }
        SandboxRunner runner = new SandboxRunner(sandboxConfig);
        WorkerApiClient apiClient = new WorkerApiClient(config.platformBaseUrl(), config.workerToken());
        WorkerOrphanCleaner orphanCleaner = new WorkerOrphanCleaner(config);
        WorkerScheduler scheduler = new WorkerScheduler(config, new PlatformGateway.Http(apiClient),
                runner::execute, runner::cancel, uploader, registry,
                orphanCleaner::cleanup);
        scheduler.start();
        System.out.println("benchmark-worker started workerId=" + config.workerId()
                + " platform=" + config.platformBaseUrl() + " modelRelay=" + config.modelRelayEndpoint());

        CountDownLatch stop = new CountDownLatch(1);
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            scheduler.close();
            relay.stop(1);
            modelPort.close();
            uploader.close();
            if ((Object) apiClient instanceof AutoCloseable c) {
                try { c.close(); } catch (Exception ignored) { }
            }
            stop.countDown();
        }, "pa-worker-shutdown"));
        stop.await();
    }
}
