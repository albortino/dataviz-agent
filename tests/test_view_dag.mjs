import assert from 'node:assert/strict';
import { DuckDBEngine } from '../static/js/duckdb-engine.js';

console.log('Testing DuckDB View DAG Lineage & Cohort Branching...');

const engine = new DuckDBEngine();

// Mock connection to avoid network CDN download of duckdb-wasm in unit tests
const executedQueries = [];
engine.conn = {
    async query(sql) {
        executedQueries.push(sql);
        return {
            getChild(name) {
                return {
                    get(idx) { return 42; }
                };
            }
        };
    }
};
engine.hasTable = true;
engine.tableName = 'dataset';
engine.activeViewName = 'dataset';

// Test 1: Create virtual cohort view
const cohortRes = await engine.createCohortView(
    'v_high_value',
    'dataset',
    'salary > 100000',
    ['salary']
);

assert.equal(cohortRes.name, 'v_high_value');
assert.equal(cohortRes.parent, 'dataset');
assert.equal(cohortRes.rowCount, 42);
assert.equal(executedQueries.length, 2);
assert.ok(executedQueries[0].includes('CREATE OR REPLACE VIEW v_high_value AS SELECT * FROM dataset WHERE salary > 100000;'));
console.log('✓ Test 1 passed: Virtual cohort view registered in DAG with correct SQL statement');

// Test 2: Multi-tier DAG branching (child of child)
const subCohortRes = await engine.createCohortView(
    'v_engineering_high_value',
    'v_high_value',
    "department = 'Engineering'",
    ['department']
);

assert.equal(subCohortRes.name, 'v_engineering_high_value');
assert.equal(subCohortRes.parent, 'v_high_value');
console.log('✓ Test 2 passed: Multi-tier child-of-child view created');

// Test 3: Lineage traversal from leaf to root
const lineage = engine.getSchemaLineage('v_engineering_high_value');
assert.equal(lineage.length, 3, 'Lineage must contain root, parent, and leaf');
assert.equal(lineage[0].name, 'dataset');
assert.equal(lineage[0].isRoot, true);
assert.equal(lineage[1].name, 'v_high_value');
assert.equal(lineage[1].whereClause, 'salary > 100000');
assert.equal(lineage[2].name, 'v_engineering_high_value');
assert.equal(lineage[2].whereClause, "department = 'Engineering'");
console.log('✓ Test 3 passed: Lineage DAG accurately traces ancestry back to root dataset');

// Test 4: Switching active view
engine.switchActiveView('v_high_value');
assert.equal(engine.activeViewName, 'v_high_value');

assert.throws(() => {
    engine.switchActiveView('non_existent_view');
}, /does not exist in registry/);
console.log('✓ Test 4 passed: Active view switched and non-existent view rejected');

// Test 5: Column modification impact validation (stale view detection)
const affectedSalary = engine.validateColumnModification('salary');
assert.deepEqual(affectedSalary, ['v_high_value']);
assert.equal(engine.viewRegistry.get('v_high_value').isStale, true);

const affectedDept = engine.validateColumnModification('department');
assert.deepEqual(affectedDept, ['v_engineering_high_value']);
assert.equal(engine.viewRegistry.get('v_engineering_high_value').isStale, true);

const affectedUnrelated = engine.validateColumnModification('unrelated_col');
assert.deepEqual(affectedUnrelated, []);
console.log('✓ Test 5 passed: Pre-flight column modification identifies dependent views in DAG');

console.log('All View DAG tests passed successfully!\n');
