#!/usr/bin/env node
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const index_js_1 = require("@modelcontextprotocol/sdk/server/index.js");
const stdio_js_1 = require("@modelcontextprotocol/sdk/server/stdio.js");
const types_js_1 = require("@modelcontextprotocol/sdk/types.js");
const zod_1 = require("zod");
// Define schemas based on API_CONTRACT_Version2.md
const InitiateInputSchema = zod_1.z.object({
    project_title: zod_1.z.string(),
    user_prompt: zod_1.z.string(),
    references: zod_1.z.array(zod_1.z.string()),
    raw_data: zod_1.z.string(),
});
const InitiateOutputSchema = zod_1.z.object({
    status: zod_1.z.string(),
    project_id: zod_1.z.string(),
    workflow_stage: zod_1.z.string(),
    next_steps: zod_1.z.array(zod_1.z.string()),
    errors: zod_1.z.array(zod_1.z.string()),
    log: zod_1.z.array(zod_1.z.string()),
});
// Generate unique project ID
function generateProjectId() {
    return `proj_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}
// Tool definitions
const tools = [
    {
        name: "initiate",
        description: "Starts a research project and returns the next tool call for you (the AI client) to make. It does not call other tools itself.",
        inputSchema: {
            type: "object",
            properties: {
                project_title: { type: "string", description: "Title of the research project" },
                user_prompt: { type: "string", description: "Initial research question or prompt" },
                references: { type: "array", items: { type: "string" }, description: "List of reference materials" },
                raw_data: { type: "string", description: "Path to raw data file" },
            },
            required: ["project_title", "user_prompt", "references", "raw_data"],
        },
    },
];
// Create and configure the server
const server = new index_js_1.Server({
    name: "academic-research-orchestrator",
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
    try {
        if (name === "initiate") {
            // Validate input
            const validatedArgs = InitiateInputSchema.parse(args);
            const projectId = generateProjectId();
            // This server never runs commands or calls other servers.
            // User text is passed along as data for the client to use.
            const response = {
                status: "success",
                project_id: projectId,
                workflow_stage: "initiated",
                next_tool_call: {
                    server: "academic-research-initiator",
                    tool: "refine",
                    arguments: {
                        project_id: projectId,
                        prompt: validatedArgs.user_prompt,
                        references: validatedArgs.references,
                    },
                },
                next_steps: [
                    "Call refine using next_tool_call, then work through its guiding questions with the researcher",
                    `Call process on the academic-data-processor server (raw data: ${validatedArgs.raw_data})`,
                    "Call generate on the academic-code-generator server, with analysis_plan as a list",
                    "Call run on the academic-code-executor server, after the researcher has reviewed the scripts",
                    "Call compose on the academic-research-writer server",
                ],
                errors: [],
                log: [`Project ${projectId} initiated at ${new Date().toISOString()}`],
            };
            return {
                content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
            };
        }
        throw new Error(`Unknown tool: ${name}`);
    }
    catch (error) {
        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify({
                        status: "error",
                        errors: [error.message],
                        log: [`Error in ${name}: ${error.message}`],
                    }, null, 2),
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
    console.error("Research Orchestrator Server started and connected via STDIN/STDOUT.");
}
main().catch((error) => {
    console.error("Failed to start server:", error);
    process.exit(1);
});
