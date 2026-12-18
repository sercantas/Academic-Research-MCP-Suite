#!/usr/bin/env node
"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
const index_js_1 = require("@modelcontextprotocol/sdk/server/index.js");
const stdio_js_1 = require("@modelcontextprotocol/sdk/server/stdio.js");
const types_js_1 = require("@modelcontextprotocol/sdk/types.js");
const zod_1 = require("zod");
const fs = __importStar(require("fs/promises"));
const path = __importStar(require("path"));
// Define schemas based on API_CONTRACT_Version2.md
const ProcessInputSchema = zod_1.z.object({
    project_id: zod_1.z.string(),
    refined_question: zod_1.z.string(),
    hypotheses: zod_1.z.array(zod_1.z.string()),
    operational_definitions: zod_1.z.record(zod_1.z.string(), zod_1.z.any()),
    raw_data: zod_1.z.string(),
});
const ProcessOutputSchema = zod_1.z.object({
    status: zod_1.z.string(),
    cleaned_data: zod_1.z.string(),
    processing_log: zod_1.z.array(zod_1.z.string()),
    decision_rationale: zod_1.z.string(),
    errors: zod_1.z.array(zod_1.z.string()),
    log: zod_1.z.array(zod_1.z.string()),
});
// Tool definitions
const tools = [
    {
        name: "process",
        description: "Reads a CSV file and reports data quality (types, missing values, duplicates, outliers). Does not change or remove any data.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Unique project identifier" },
                refined_question: { type: "string", description: "The refined research question" },
                hypotheses: { type: "array", items: { type: "string" }, description: "List of research hypotheses" },
                operational_definitions: { type: "object", description: "Operational definitions of key concepts" },
                raw_data: { type: "string", description: "Path to raw data file" },
            },
            required: ["project_id", "refined_question", "hypotheses", "operational_definitions", "raw_data"],
        },
    },
];
// Helper functions for data processing
async function readDataFile(filePath) {
    try {
        const data = await fs.readFile(filePath, 'utf-8');
        return data;
    }
    catch (error) {
        throw new Error(`Failed to read data file: ${error.message}`);
    }
}
async function writeDataFile(filePath, data) {
    try {
        // Ensure directory exists
        const dir = path.dirname(filePath);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(filePath, data, 'utf-8');
    }
    catch (error) {
        throw new Error(`Failed to write data file: ${error.message}`);
    }
}
// Minimal CSV reader: quoted fields may contain commas, line breaks and "" (a literal quote).
function parseCSV(text) {
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    const src = text.replace(/^\uFEFF/, "");
    for (let i = 0; i < src.length; i++) {
        const c = src[i];
        if (inQuotes) {
            if (c !== '"')
                field += c;
            else if (src[i + 1] === '"') {
                field += '"';
                i++;
            }
            else
                inQuotes = false;
        }
        else if (c === '"' && field === "")
            inQuotes = true;
        else if (c === ",") {
            row.push(field);
            field = "";
        }
        else if (c === "\n" || c === "\r") {
            if (c === "\r" && src[i + 1] === "\n")
                i++;
            row.push(field);
            rows.push(row);
            row = [];
            field = "";
        }
        else
            field += c;
    }
    if (inQuotes)
        throw new Error("Malformed CSV: a quoted value is never closed");
    if (field !== "" || row.length > 0) {
        row.push(field);
        rows.push(row);
    }
    const nonEmpty = rows.filter(r => r.some(cell => cell.trim()));
    if (nonEmpty.length < 2)
        throw new Error("The file needs a header row and at least one data row");
    const width = nonEmpty[0].length;
    nonEmpty.forEach((r, i) => {
        if (r.length !== width) {
            throw new Error(`Malformed CSV: data row ${i} has ${r.length} values but the header has ${width}`);
        }
    });
    return nonEmpty;
}
function isMissing(value) {
    return ["", "na", "null"].includes(value.trim().toLowerCase());
}
function analyzeDataQuality(rows) {
    if (rows.length === 0) {
        return {
            totalRows: 0,
            totalColumns: 0,
            missingValues: {},
            missingPercentage: {},
            dataTypes: {},
            outliers: {},
            duplicateRows: 0,
            summary: "No data to analyze"
        };
    }
    const headers = rows[0].map(h => h.trim());
    const dataRows = rows.slice(1);
    const missingValues = {};
    const missingPercentage = {};
    const dataTypes = {};
    const columnData = {};
    // Initialize
    headers.forEach(header => {
        missingValues[header] = 0;
        columnData[header] = [];
    });
    // Analyze each row
    dataRows.forEach(row => {
        const cells = row.map(c => c.trim());
        headers.forEach((header, index) => {
            const value = cells[index] || '';
            if (isMissing(value)) {
                missingValues[header]++;
            }
            else {
                columnData[header].push(value);
            }
        });
    });
    // Calculate missing percentages and infer data types
    headers.forEach(header => {
        missingPercentage[header] = (missingValues[header] / dataRows.length) * 100;
        dataTypes[header] = inferDataType(columnData[header]);
    });
    // Detect outliers for numeric columns
    const outliers = {};
    headers.forEach(header => {
        if (dataTypes[header] === 'numeric' || dataTypes[header] === 'integer') {
            outliers[header] = detectOutliers(columnData[header]);
        }
    });
    // Detect duplicate rows
    const uniqueRows = new Set(dataRows.map(row => JSON.stringify(row)));
    const duplicateRows = dataRows.length - uniqueRows.size;
    const summary = `Data Quality Summary: ${dataRows.length} rows, ${headers.length} columns. 
Missing data ranges from ${Math.min(...Object.values(missingPercentage)).toFixed(1)}% to ${Math.max(...Object.values(missingPercentage)).toFixed(1)}%. 
${duplicateRows} duplicate rows detected.`;
    return {
        totalRows: dataRows.length,
        totalColumns: headers.length,
        missingValues,
        missingPercentage,
        dataTypes,
        outliers,
        duplicateRows,
        summary
    };
}
function inferDataType(values) {
    if (values.length === 0)
        return 'unknown';
    const numericCount = values.filter(v => !isNaN(Number(v))).length;
    const numericRatio = numericCount / values.length;
    if (numericRatio > 0.8) {
        // Check if integers
        const integerCount = values.filter(v => Number.isInteger(Number(v))).length;
        return integerCount / values.length > 0.9 ? 'integer' : 'numeric';
    }
    // Check for dates
    const dateCount = values.filter(v => !isNaN(Date.parse(v))).length;
    if (dateCount / values.length > 0.8)
        return 'date';
    // Check for boolean
    const boolCount = values.filter(v => /^(true|false|yes|no|0|1)$/i.test(v)).length;
    if (boolCount / values.length > 0.8)
        return 'boolean';
    return 'categorical';
}
function detectOutliers(values) {
    const numbers = values.map(v => Number(v)).filter(n => !isNaN(n));
    if (numbers.length < 4)
        return [];
    // Sort for quartile calculation
    numbers.sort((a, b) => a - b);
    const q1Index = Math.floor(numbers.length * 0.25);
    const q3Index = Math.floor(numbers.length * 0.75);
    const q1 = numbers[q1Index];
    const q3 = numbers[q3Index];
    const iqr = q3 - q1;
    const lowerBound = q1 - 1.5 * iqr;
    const upperBound = q3 + 1.5 * iqr;
    return numbers.filter(n => n < lowerBound || n > upperBound);
}
function processCSVData(rawData, operationalDefs) {
    const processingSteps = [];
    const decisions = [];
    const rows = parseCSV(rawData);
    const headers = rows[0].map(h => h.trim());
    const qualityReport = analyzeDataQuality(rows);
    processingSteps.push(qualityReport.summary);
    processingSteps.push(`Detected columns: ${headers.join(', ')}`);
    const missingColumns = Object.keys(operationalDefs)
        .filter(col => !headers.some(h => h.toLowerCase().includes(col.toLowerCase())));
    if (missingColumns.length > 0) {
        processingSteps.push(`Warning: Missing expected columns: ${missingColumns.join(', ')}`);
    }
    Object.entries(qualityReport.dataTypes).forEach(([col, type]) => {
        processingSteps.push(`Column '${col}' detected as ${type}`);
    });
    Object.entries(qualityReport.missingPercentage).forEach(([col, pct]) => {
        if (pct > 0)
            processingSteps.push(`Column '${col}' has ${pct.toFixed(1)}% missing values`);
    });
    Object.entries(qualityReport.outliers).forEach(([col, values]) => {
        if (values.length > 0)
            processingSteps.push(`Column '${col}' has ${values.length} outliers flagged`);
    });
    decisions.push("No rows or values were changed or removed");
    decisions.push("How to handle missing values, duplicates and outliers is for the researcher to decide");
    return { cleanedData: rawData, processingSteps, decisions, qualityReport };
}
// Create and configure the server
const server = new index_js_1.Server({
    name: "academic-data-processor-wrangler",
    version: "1.1.7",
}, {
    capabilities: {
        tools: {},
    },
});
// Handle tool listing
server.setRequestHandler(types_js_1.ListToolsRequestSchema, async () => {
    return { tools };
});
// Handle tool calls
server.setRequestHandler(types_js_1.CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const serverLogs = [];
    try {
        if (name === "process") {
            serverLogs.push(`Starting data processing for project: ${args?.project_id || 'unknown'}`);
            // Validate input
            const validatedArgs = ProcessInputSchema.parse(args);
            serverLogs.push("Input validation successful");
            // Read raw data
            // A missing or unreadable file is an error. Never substitute other data.
            const rawData = await readDataFile(validatedArgs.raw_data);
            serverLogs.push(`Successfully read raw data from: ${validatedArgs.raw_data}`);
            // Process the data
            const { cleanedData, processingSteps, decisions, qualityReport, } = processCSVData(rawData, validatedArgs.operational_definitions);
            serverLogs.push(...processingSteps);
            // Create output file path
            const outputDir = "./processed_data";
            const cleanedDataPath = path.join(outputDir, `${validatedArgs.project_id}_cleaned.csv`);
            // Write cleaned data
            await writeDataFile(cleanedDataPath, cleanedData);
            serverLogs.push(`Cleaned data written to: ${cleanedDataPath}`);
            // Write data quality report
            const qualityReportPath = path.join(outputDir, `${validatedArgs.project_id}_quality_report.json`);
            await writeDataFile(qualityReportPath, JSON.stringify(qualityReport, null, 2));
            serverLogs.push(`Data quality report written to: ${qualityReportPath}`);
            // Create decision rationale
            const rationale = `Data Processing Report for Project ${validatedArgs.project_id}
${'='.repeat(60)}

RESEARCH CONTEXT
Research Question: "${validatedArgs.refined_question}"

Hypotheses:
${validatedArgs.hypotheses.map((h, i) => `${i + 1}. ${h}`).join('\n')}

Operational Definitions:
${Object.entries(validatedArgs.operational_definitions).map(([key, value]) => `- ${key}: ${typeof value === 'object' ? JSON.stringify(value, null, 2) : value}`).join('\n')}

DATA QUALITY SUMMARY
- Total Rows: ${qualityReport.totalRows}
- Total Columns: ${qualityReport.totalColumns}
- Duplicate Rows Found (kept): ${qualityReport.duplicateRows}

Missing Data Analysis:
${Object.entries(qualityReport.missingPercentage).map(([col, pct]) => `  - ${col}: ${pct.toFixed(1)}% missing`).join('\n')}

Data Types Detected:
${Object.entries(qualityReport.dataTypes).map(([col, type]) => `  - ${col}: ${type}`).join('\n')}

Outliers Detected:
${Object.entries(qualityReport.outliers).map(([col, outliers]) => `  - ${col}: ${outliers.length} outliers`).join('\n')}

PROCESSING DECISIONS
${decisions.map((d, i) => `${i + 1}. ${d}`).join('\n')}

RECOMMENDATIONS
- Review data quality report for any concerns
- Consider additional data validation if missing data > 30%
- Outliers have been flagged but retained for analysis
- Ensure measurement scales align with operational definitions
`;
            const response = {
                status: "success",
                cleaned_data: cleanedDataPath,
                processing_log: processingSteps,
                decision_rationale: rationale,
                errors: [],
                log: serverLogs,
            };
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify(response, null, 2),
                    },
                ],
            };
        }
        throw new Error(`Unknown tool: ${name}`);
    }
    catch (error) {
        serverLogs.push(`Error in '${name}' tool: ${error.message}`);
        const errMessages = error instanceof zod_1.z.ZodError ? error.issues.map(e => e.message) : [error.message];
        const errorResponse = {
            status: "error",
            cleaned_data: "",
            processing_log: [],
            decision_rationale: "",
            errors: errMessages,
            log: serverLogs,
        };
        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify(errorResponse, null, 2),
                },
            ],
            isError: true,
        };
    }
});
// Start the server
async function main() {
    const transport = new stdio_js_1.StdioServerTransport();
    await server.connect(transport);
    console.error("Data Processor Wrangler Server started and connected via STDIN/STDOUT.");
}
main().catch((error) => {
    console.error("Failed to start server:", error);
    process.exit(1);
});
