/**
 * Bring Your Own Compute (BYOC) & Jupyter Bridge Module
 * Connects to local/remote Jupyter kernels (ws://localhost:8888) or Python workers (ws://localhost:8100).
 * Implements the minimal Delta-Egress pipeline (transfers only feature columns via Arrow/Parquet,
 * receives 2D/cluster coordinates, and executes local in-memory joins).
 */

export class JupyterBridge {
    constructor(duckdbEngine) {
        this.duckdb = duckdbEngine;
        this.socket = null;
        this.endpointUrl = 'ws://localhost:8888';
        this.pendingRequests = new Map();
        this.requestIdCounter = 1;
        this.connectionState = 'disconnected'; // 'disconnected' | 'connecting' | 'connected'
    }

    /**
     * Connect to local loopback WebSocket or remote Python server
     */
    connect(url = null) {
        if (url) this.endpointUrl = url;
        if (this.socket && this.socket.readyState === WebSocket.OPEN) {
            return Promise.resolve(true);
        }

        return new Promise((resolve, reject) => {
            this.connectionState = 'connecting';
            try {
                this.socket = new WebSocket(this.endpointUrl);
                this.socket.binaryType = 'arraybuffer';

                this.socket.onopen = () => {
                    this.connectionState = 'connected';
                    console.info(`[BYOC Bridge] Connected to worker: ${this.endpointUrl}`);
                    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
                        window.dispatchEvent(new CustomEvent('byoc:status-changed', {
                            detail: { status: 'connected', url: this.endpointUrl }
                        }));
                    }
                    resolve(true);
                };

                this.socket.onmessage = (event) => {
                    this.handleMessage(event);
                };

                this.socket.onerror = (err) => {
                    console.warn('[BYOC Bridge] WebSocket error:', err);
                    this.connectionState = 'disconnected';
                    reject(err);
                };

                this.socket.onclose = () => {
                    this.connectionState = 'disconnected';
                    console.info('[BYOC Bridge] Connection closed.');
                    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
                        window.dispatchEvent(new CustomEvent('byoc:status-changed', {
                            detail: { status: 'disconnected', url: this.endpointUrl }
                        }));
                    }
                };
            } catch (err) {
                this.connectionState = 'disconnected';
                reject(err);
            }
        });
    }

    disconnect() {
        if (this.socket) {
            try { this.socket.close(); } catch (e) { }
            this.socket = null;
        }
        this.connectionState = 'disconnected';
    }

    isConnected() {
        return this.socket && this.socket.readyState === WebSocket.OPEN;
    }

    /**
     * Dispatch message to worker and await response
     */
    sendRequest(payload) {
        return new Promise((resolve, reject) => {
            if (!this.isConnected()) {
                return reject(new Error('BYOC worker is not connected'));
            }

            const reqId = `req_${this.requestIdCounter++}`;
            payload.requestId = reqId;

            const timeoutId = setTimeout(() => {
                if (this.pendingRequests.has(reqId)) {
                    this.pendingRequests.delete(reqId);
                    reject(new Error(`BYOC request ${reqId} timed out after 45 seconds`));
                }
            }, 45000);

            this.pendingRequests.set(reqId, { resolve, reject, timeoutId });
            this.socket.send(JSON.stringify(payload));
        });
    }

    handleMessage(event) {
        try {
            const data = JSON.parse(event.data);
            if (data.requestId && this.pendingRequests.has(data.requestId)) {
                const { resolve, reject, timeoutId } = this.pendingRequests.get(data.requestId);
                clearTimeout(timeoutId);
                this.pendingRequests.delete(data.requestId);

                if (data.error) {
                    reject(new Error(data.error));
                } else {
                    resolve(data.result);
                }
            }
        } catch (err) {
            console.warn('[BYOC Bridge] Failed to parse incoming WebSocket message:', err);
        }
    }

    /**
     * Execute Delta-Egress projection (UMAP / HDBSCAN / PCA):
     * Slices only selected feature columns, sends to worker, joins coordinates locally.
     * @param {Array<string>} featureColumns - Target continuous columns to project
     * @param {string} [method='umap'] - Projection method ('umap' | 'hdbscan' | 'pca')
     */
    async executeProjectionDelta(featureColumns = [], method = 'umap') {
        if (!this.duckdb || !this.duckdb.conn) {
            throw new Error('DuckDB engine is not initialized');
        }
        if (!Array.isArray(featureColumns) || featureColumns.length === 0) {
            throw new Error('No feature columns specified for projection');
        }

        const activeTable = this.duckdb.activeViewName || this.duckdb.tableName || 'dataset';
        
        // Ensure table has an __id column for joining back
        const idColCheck = await this.duckdb.queryRows(`PRAGMA table_info('${activeTable}');`);
        const colNames = idColCheck.map(c => c.name);
        const hasId = colNames.includes('__row_id') || colNames.includes('id');
        const idExpr = hasId ? (colNames.includes('__row_id') ? '__row_id' : 'id') : 'ROW_NUMBER() OVER () as __row_id';

        const safeCols = featureColumns.map(c => `"${c.replace(/"/g, '""')}"`).join(', ');
        const extractSql = `SELECT ${idExpr}, ${safeCols} FROM ${activeTable};`;
        const featuresData = await this.duckdb.queryRows(extractSql);

        console.info(`[BYOC Bridge] Transmitting ${featuresData.length} rows x ${featureColumns.length} feature delta to worker...`);

        // Transmit feature delta to worker
        const result = await this.sendRequest({
            action: 'project_features',
            method,
            features: featureColumns,
            records: featuresData
        });

        // Result expected: Array of { id, x, y, cluster_id }
        if (!result || !Array.isArray(result) || result.length === 0) {
            throw new Error('Worker returned empty coordinate delta');
        }

        // Ingest coordinates back into DuckDB and join
        const coordsJson = JSON.stringify(result);
        const coordsFileName = `coords_${Date.now()}.json`;
        const encoder = new TextEncoder();
        await this.duckdb.db.registerFileBuffer(coordsFileName, encoder.encode(coordsJson));

        try {
            await this.duckdb.conn.query(`CREATE OR REPLACE TEMP TABLE _byoc_coords AS SELECT * FROM read_json_auto('${coordsFileName}');`);
            
            // Add or update projection columns in the base dataset
            const coordCols = Object.keys(result[0] || {}).filter(k => k !== 'id' && k !== '__row_id');
            for (const col of coordCols) {
                try {
                    await this.duckdb.conn.query(`ALTER TABLE ${this.duckdb.tableName} ADD COLUMN ${col} DOUBLE;`);
                } catch (e) { /* Column may already exist */ }
            }

            const idMatch = hasId ? (colNames.includes('__row_id') ? '__row_id' : 'id') : '__row_id';
            const setClause = coordCols.map(c => `${c} = c.${c}`).join(', ');
            await this.duckdb.conn.query(`
                UPDATE ${this.duckdb.tableName}
                SET ${setClause}
                FROM _byoc_coords c
                WHERE ${this.duckdb.tableName}.${idMatch} = c.id OR ${this.duckdb.tableName}.${idMatch} = c.__row_id;
            `);

            console.info(`[BYOC Bridge] Successfully joined ${result.length} projection coordinates into '${this.duckdb.tableName}'.`);
        } finally {
            await this.duckdb.db.dropFile(coordsFileName);
        }

        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(new CustomEvent('byoc:projection-completed', {
                detail: { method, rowCount: result.length, columns: Object.keys(result[0] || {}) }
            }));
        }

        return result;
    }
}
