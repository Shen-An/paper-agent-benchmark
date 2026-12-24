package org.paperagent.sandbox;

/**
 * Test-only helper JVM: runs one long HANG sandbox execution so the acceptance test can SIGKILL
 * the executor process and verify orphan cleanup leaves no running sandbox behind.
 * Usage: OrphanSimulatorMain &lt;executionId&gt; &lt;wallTimeoutSeconds&gt; &lt;epoch&gt;
 */
public final class OrphanSimulatorMain {
    public static void main(String[] args) throws Exception {
        String executionId = args[0];
        int wallTimeout = Integer.parseInt(args[1]);
        long epoch = Long.parseLong(args[2]);
        SandboxRunner runner = new SandboxRunner(R03TestSupport.testConfig());
        SandboxExecutionRequest base = R03TestSupport.request(executionId, "orphan-case", "orphan simulation",
                R03TestSupport.runtime(1, 128, wallTimeout, "HANG"));
        SandboxExecutionRequest req = new SandboxExecutionRequest(executionId, epoch, base.agentBundle(), base.evalImageDigest(),
                base.corpusRev(), base.dshVersion(), base.model(), base.runtime(), base.input());
        SandboxExecutionResult result = runner.execute(req);
        System.out.println("[OrphanSimulator] finished status=" + result.status());
    }
}
