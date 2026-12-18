import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import * as fs from "fs/promises";
import * as path from "path";

// Define schemas based on API_CONTRACT_Version2.md
const ProcessInputSchema = z.object({
  project_id: z.string(),
  refined_question: z.string(),
  hypotheses: z.array(z.string()),
  operational_definitions: z.record(z.string(), z.any()),
  raw_data: z.string(),
});

const ProcessOutputSchema = z.object({
  status: z.string(),
  cleaned_data: z.string(),
  processing_log: z.array(z.string()),
  decision_rationale: z.string(),
  errors: z.array(z.string()),
  log: z.array(z.string()),
});

// Tool definitions
const tools: Tool[] = [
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
async function readDataFile(filePath: string): Promise<string> {
  try {
    const data = await fs.readFile(filePath, 'utf-8');
    return data;
  } catch (error: any) {
    throw new Error(`Failed to read data file: ${error.message}`);
  }
}

async function writeDataFile(filePath: string, data: string): Promise<void> {
  try {
    // Ensure directory exists
    const dir = path.dirname(filePath);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(filePath, data, 'utf-8');
  } catch (error: any) {
    throw new Error(`Failed to write data file: ${error.message}`);
  }
}

interface DataQualityReport {
  totalRows: number;
  totalColumns: number;
  missingValues: Record<string, number>;
  missingPercentage: Record<string, number>;
  dataTypes: Record<string, string>;
  outliers: Record<string, number[]>;
  duplicateRows: number;
  summary: string;
}

// Minimal CSV reader: quoted fields may contain commas, line breaks and "" (a literal quote).
function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, "");

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c !== '"') field += c;
      else if (src[i + 1] === '"') { field += '"'; i++; }
      else inQuotes = false;
    } else if (c === '"' && field === "") inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (inQuotes) throw new Error("Malformed CSV: a quoted value is never closed");
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }

  const nonEmpty = rows.filter(r => r.some(cell => cell.trim()));
  if (nonEmpty.length < 2) throw new Error("The file needs a header row and at least one data row");
  const width = nonEmpty[0].length;
  nonEmpty.forEach((r, i) => {
    if (r.length !== width) {
      throw new Error(`Malformed CSV: data row ${i} has ${r.length} values but the header has ${width}`);
    }
  });
  return nonEmpty;
}

function isMissing(value: string): boolean {
  return ["", "na", "null"].includes(value.trim().toLowerCase());
}

function analyzeDataQuality(rows: string[][]): DataQualityReport {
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
  
  const missingValues: Record<string, number> = {};
  const missingPercentage: Record<string, number> = {};
  const dataTypes: Record<string, string> = {};
  const columnData: Record<string, string[]> = {};
  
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
      } else {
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
  const outliers: Record<string, number[]> = {};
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

function inferDataType(values: string[]): string {
  if (values.length === 0) return 'unknown';
  
  const numericCount = values.filter(v => !isNaN(Number(v))).length;
  const numericRatio = numericCount / values.length;
  
  if (numericRatio > 0.8) {
    // Check if integers
    const integerCount = values.filter(v => Number.isInteger(Number(v))).length;
    return integerCount / values.length > 0.9 ? 'integer' : 'numeric';
  }
  
  // Check for dates
  const dateCount = values.filter(v => !isNaN(Date.parse(v))).length;
  if (dateCount / values.length > 0.8) return 'date';
  
  // Check for boolean
  const boolCount = values.filter(v => /^(true|false|yes|no|0|1)$/i.test(v)).length;
  if (boolCount / values.length > 0.8) return 'boolean';
  
  return 'categorical';
}

function detectOutliers(values: string[]): number[] {
  const numbers = values.map(v => Number(v)).filter(n => !isNaN(n));
  if (numbers.length < 4) return [];
  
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

function processCSVData(rawData: string, operationalDefs: Record<string, any>): {
  cleanedData: string;
  processingSteps: string[];
  decisions: string[];
  qualityReport: DataQualityReport;
} {
  const processingSteps: string[] = [];
  const decisions: string[] = [];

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
    if (pct > 0) processingSteps.push(`Column '${col}' has ${pct.toFixed(1)}% missing values`);
  });
  Object.entries(qualityReport.outliers).forEach(([col, values]) => {
    if (values.length > 0) processingSteps.push(`Column '${col}' has ${values.length} outliers flagged`);
  });

  decisions.push("No rows or values were changed or removed");
  decisions.push("How to handle missing values, duplicates and outliers is for the researcher to decide");

  return { cleanedData: rawData, processingSteps, decisions, qualityReport };
}

// Create and configure the server
const server = new Server(
  {
    name: "academic-data-processor-wrangler",
    version: "1.1.7",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// Handle tool listing
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools };
});

// Handle tool calls
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const serverLogs: string[] = [];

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
      const {
        cleanedData,
        processingSteps,
        decisions,
        qualityReport,
      } = processCSVData(rawData, validatedArgs.operational_definitions);
      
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
  } catch (error: any) {
    serverLogs.push(`Error in '${name}' tool: ${error.message}`);
    const errMessages = error instanceof z.ZodError ? error.issues.map(e => e.message) : [error.message];
    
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
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Data Processor Wrangler Server started and connected via STDIN/STDOUT.");
}

main().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});
