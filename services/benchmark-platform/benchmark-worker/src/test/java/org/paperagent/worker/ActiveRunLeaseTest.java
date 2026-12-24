package org.paperagent.worker;

import java.util.Set;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class ActiveRunLeaseTest {

    @Test
    void canStartNewCaseRespectsCancellingLeaseLostAndExpiry() {
        long future = System.currentTimeMillis() + 60_000;
        ActiveRunLease lease = new ActiveRunLease("RUN-1", "worker-1", 1L, future);
        assertThat(lease.runId()).isEqualTo("RUN-1");
        assertThat(lease.workerId()).isEqualTo("worker-1");
        assertThat(lease.epoch()).isEqualTo(1L);
        assertThat(lease.isCancelling()).isFalse();
        assertThat(lease.isLeaseLost()).isFalse();
        assertThat(lease.canStartNewCase()).isTrue();

        lease.markCancelling();
        assertThat(lease.canStartNewCase()).isFalse();
        assertThat(lease.isLeaseLost()).isFalse();

        ActiveRunLease another = new ActiveRunLease("RUN-2", "worker-1", 1L, future);
        another.markLeaseLost();
        assertThat(another.canStartNewCase()).isFalse();
        assertThat(another.isLeaseLost()).isTrue();
    }

    @Test
    void expiredLeaseAutoMarksLeaseLost() {
        long past = System.currentTimeMillis() - 5_000;
        ActiveRunLease lease = new ActiveRunLease("RUN-1", "worker-1", 2L, past);
        assertThat(lease.canStartNewCase()).isFalse();
        assertThat(lease.isLeaseLost()).isTrue();
        assertThat(lease.leaseLostFlag()).isTrue();
    }

    @Test
    void executionIdsAreSafeUniqueAndRegistrySnapshotIsImmutable() {
        Set<String> seen = new java.util.HashSet<>();
        for (int i = 0; i < 100; i++) {
            String id = ActiveRunLease.newExecutionId();
            assertThat(id).matches("^[A-Za-z0-9._-]{1,128}$");
            assertThat(seen.add(id)).isTrue();
        }
        ActiveRunLease lease = new ActiveRunLease("RUN-1", "worker-1", 1L, System.currentTimeMillis() + 60_000);
        String e1 = lease.executionIdFor("C-1001@v1");
        String e2 = lease.executionIdFor("C-1002@v2");
        lease.registerExecution(e1);
        lease.registerExecution(e2);
        assertThat(lease.isActiveExecution(e1)).isTrue();
        assertThat(lease.activeExecutionIdsSnapshot()).containsExactlyInAnyOrder(e1, e2);
        lease.unregisterExecution(e1);
        assertThat(lease.activeExecutionIdsSnapshot()).containsExactly(e2);
        assertThat(lease.isActiveExecution(e1)).isFalse();

        ActiveRunLease updated = new ActiveRunLease("RUN-1", "worker-1", 1L, System.currentTimeMillis() + 60_000);
        updated.updateLease(2L, System.currentTimeMillis() + 90_000);
        assertThat(updated.epoch()).isEqualTo(2L);
        assertThat(updated.canStartNewCase()).isTrue();
    }
}
