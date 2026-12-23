package org.paperagent.platform.config;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.ResultSet;
import java.util.HashSet;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.paperagent.platform.bootstrap.BenchmarkPlatformApplication;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(classes = BenchmarkPlatformApplication.class)
@ActiveProfiles("test")
class SchemaContractTest {
    @Autowired
    JdbcTemplate jdbc;

    @Test
    void createsExactlyTheTwelveDocumentedTablesWithoutPhysicalForeignKeys() throws Exception {
        Set<String> tables = new HashSet<>(jdbc.queryForList("""
                SELECT LOWER(table_name) FROM information_schema.tables
                WHERE LOWER(table_schema) = 'public'
                """, String.class));
        assertThat(tables).contains(
                "users", "agents", "agent_releases", "model_deployments",
                "benchmark_cases", "benchmark_suites", "benchmark_runs", "benchmark_results",
                "benchmark_baselines", "feedback", "rsi_experiments", "rsi_rounds");
        assertThat(tables).containsOnly(
                "users", "agents", "agent_releases", "model_deployments",
                "benchmark_cases", "benchmark_suites", "benchmark_runs", "benchmark_results",
                "benchmark_baselines", "feedback", "rsi_experiments", "rsi_rounds",
                "flyway_schema_history");

        Integer foreignKeys = jdbc.queryForObject("""
                SELECT COUNT(*) FROM information_schema.table_constraints
                WHERE LOWER(table_schema) = 'public' AND constraint_type = 'FOREIGN KEY'
                """, Integer.class);
        assertThat(foreignKeys).isZero();

        String sql = Files.readString(Path.of("..", "..", "..", "db", "schema", "V001__initial_schema.sql"));
        String normalized = sql.toUpperCase().replaceAll("--.*", "");
        assertThat(normalized).doesNotContain("FOREIGN KEY").doesNotContain("REFERENCES ");
    }

    @Test
    void rsiExperimentHasNoDerivedColumns() {
        Set<String> columns = new HashSet<>(jdbc.queryForList("""
                SELECT LOWER(column_name) FROM information_schema.columns
                WHERE LOWER(table_schema) = 'public' AND LOWER(table_name) = 'rsi_experiments'
                """, String.class));
        assertThat(columns).doesNotContain("rounds", "val_delta_pp", "test_delta_pp", "candidate_version", "selector_reason");
        assertThat(columns).contains("selected_round_no");
    }
}
