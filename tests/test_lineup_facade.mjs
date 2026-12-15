import assert from 'node:assert/strict';
import { LineUpManager } from '../static/js/lineup.js';

console.log('Testing LineUpManager batch transaction and undo facade...');

// Create LineUpManager instance
const manager = new LineUpManager();

// Mock LineUp instance with batching support
let batchStarted = false;
let batchEnded = false;
let sortCalled = false;
let filterCalled = false;
let restoredDump = null;

const mockRanking = {
    startBatch() {
        batchStarted = true;
    },
    endBatch() {
        batchEnded = true;
    },
    sortBy(col, asc) {
        sortCalled = true;
        this._sort = { col, asc };
    },
    groupBy(col) {
        this._group = col;
    }
};

const mockColumn = {
    desc: { column: 'revenue' },
    setFilter(val) {
        filterCalled = true;
        this._filter = val;
    }
};

const mockDump = { ranking: { sort: 'revenue' } };

const mockInstance = {
    data: {
        getFirstRanking: () => mockRanking,
        dump: () => ({ ...mockDump }),
        restore: (dump) => {
            restoredDump = dump;
        }
    }
};

manager.instance = mockInstance;
manager.findColumn = (name) => {
    if (name === 'revenue') return mockColumn;
    return null;
};

// Test 1: Successful batch transaction
const actions = [
    { type: 'sort', column: 'revenue', asc: false },
    { type: 'filter', column: 'revenue', filter: { min: 100 } }
];

const success = manager.applyBatchTransaction(actions);
assert.equal(success, true, 'Transaction should return true');
assert.equal(batchStarted, true, 'startBatch() must be called');
assert.equal(batchEnded, true, 'endBatch() must be called');
assert.equal(sortCalled, true, 'Sort action must execute');
assert.equal(filterCalled, true, 'Filter action must execute');
assert.equal(manager.undoStack.length, 1, 'Undo stack must record previous dump');
console.log('✓ Test 1 passed: Atomic batch transaction executed with startBatch/endBatch');

// Test 2: Undo operation
const undone = manager.undo();
assert.equal(undone, true, 'Undo should succeed');
assert.deepEqual(restoredDump, mockDump, 'State should be restored to prior dump');
assert.equal(manager.undoStack.length, 0, 'Undo stack should now be empty');
console.log('✓ Test 2 passed: Undo reverted state to snapshot');

// Test 3: Batch transaction exception safety (endBatch in finally)
let startBatch2 = false;
let endBatch2 = false;

const faultRanking = {
    startBatch() { startBatch2 = true; },
    endBatch() { endBatch2 = true; },
    sortBy() { throw new Error('Simulated sort failure'); }
};

manager.instance.data.getFirstRanking = () => faultRanking;

assert.throws(() => {
    manager.applyBatchTransaction([{ type: 'sort', column: 'revenue' }]);
}, /Simulated sort failure/);

assert.equal(startBatch2, true, 'startBatch must be called before error');
assert.equal(endBatch2, true, 'endBatch must be called in finally even when action throws');
console.log('✓ Test 3 passed: Atomicity guaranteed via finally block on error');

console.log('All LineUp facade tests passed successfully!\n');
