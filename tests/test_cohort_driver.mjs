import assert from 'node:assert/strict';
import { CohortDriverEngine } from '../static/js/cohort-driver.js';

console.log('Testing CohortDriverEngine (Cohen\'s d & TVD)...');

// Mock DuckDB engine returning realistic contrast statistics
const mockDuckDB = {
    activeViewName: 'dataset',
    tableName: 'dataset',
    conn: {
        async query(sql) {
            if (sql.includes('AVG(CASE WHEN')) {
                // Return stats for numerical column: salary
                // Cohort: m1=120000, v1=100000000 (s1=10000), n1=50
                // Baseline: m2=90000, v2=100000000 (s2=10000), n2=200
                // Difference: 30000. Pooled std: 10000. Cohen's d: 3.0 (large effect)
                return {
                    get(idx) {
                        return {
                            m1_0: 120000,
                            v1_0: 100000000,
                            n1_0: 50,
                            m2_0: 90000,
                            v2_0: 100000000,
                            n2_0: 200
                        };
                    }
                };
            } else if (sql.includes('WITH total_counts AS')) {
                // Return TVD distribution for categorical column: department
                // Cohort: 80% Engineering, 20% Sales
                // Baseline: 20% Engineering, 80% Sales
                // TVD = 0.5 * (|0.8 - 0.2| + |0.2 - 0.8|) = 0.5 * (0.6 + 0.6) = 0.60
                return {
                    numRows: 2,
                    get(idx) {
                        if (idx === 0) {
                            return { cat_val: 'Engineering', p1: 0.8, p2: 0.2 };
                        } else {
                            return { cat_val: 'Sales', p1: 0.2, p2: 0.8 };
                        }
                    }
                };
            }
            return { numRows: 0, get() { return null; } };
        }
    },
    async getSchema() {
        return [
            { name: 'salary', type: 'INTEGER' },
            { name: 'department', type: 'VARCHAR' },
            { name: 'row_id', type: 'INTEGER' }
        ];
    }
};

const driverEngine = new CohortDriverEngine(mockDuckDB);

// Test 1: Full cohort analysis across numeric and categorical columns
const drivers = await driverEngine.analyzeCohort({
    whereClause: 'salary > 100000'
});

assert.ok(drivers.length >= 2, 'Should detect both numeric and categorical drivers');

// Numeric driver validation (Cohen's d)
const salaryDriver = drivers.find(d => d.column === 'salary');
assert.ok(salaryDriver, 'Salary driver must be detected');
assert.equal(salaryDriver.type, 'numeric');
assert.equal(salaryDriver.effectSize, 3.0);
assert.equal(salaryDriver.magnitude, 'large');
assert.equal(salaryDriver.direction, 'higher');
assert.ok(salaryDriver.summaryText.includes('salary is significantly higher (+3.00σ, large effect)'));
console.log('✓ Test 1 passed: Vectorized Cohen\'s d accurately computed effect size and magnitude');

// Categorical driver validation (TVD)
const deptDriver = drivers.find(d => d.column === 'department');
assert.ok(deptDriver, 'Department driver must be detected');
assert.equal(deptDriver.type, 'categorical');
assert.equal(deptDriver.effectSize, 0.60);
assert.equal(deptDriver.magnitude, 'large');
assert.equal(deptDriver.topCategory, 'Engineering');
assert.equal(deptDriver.cohortPct, 80);
assert.equal(deptDriver.baselinePct, 20);
assert.ok(deptDriver.summaryText.includes('department = "Engineering" is overrepresented (80% vs 20%)'));
console.log('✓ Test 2 passed: Total Variation Distance (TVD) correctly identified distribution shift');

// Test 3: Drivers are sorted descending by absolute effect size
for (let i = 0; i < drivers.length - 1; i++) {
    assert.ok(drivers[i].absoluteEffect >= drivers[i + 1].absoluteEffect, 'Must be sorted by absoluteEffect descending');
}
console.log('✓ Test 3 passed: Drivers ranked by statistical impact');

// Test 4: Contrast card rendering
const card = driverEngine.renderCard(drivers);
assert.equal(card.className, 'cohort-driver-card');
assert.ok(card.summary.includes('salary is significantly higher'));
console.log('✓ Test 4 passed: Contrast card representation verified');

console.log('All CohortDriver tests passed successfully!\n');
