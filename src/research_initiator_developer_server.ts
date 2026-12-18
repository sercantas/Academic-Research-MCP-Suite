import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

// This server has no language model and reads no files or literature.
// It therefore returns questions to work through, not findings.

const GUIDING_QUESTIONS: string[] = [
  "What exactly is the puzzle: which pattern, in which population, place and period?",
  "Which concepts does the question rest on, and how does the literature define each one?",
  "What would count as an indicator of each concept, and why is it a valid one?",
  "Which data contain those indicators, and what is the unit of analysis?",
  "What relationship do you expect, through what mechanism, and what evidence would count against it?",
  "What else could produce the same pattern (confounders, selection, reverse causation)?",
];

function sourceNotes(references: string[]): string {
  if (references.length === 0) {
    return "No references were supplied. No literature has been searched or reviewed.";
  }
  return [
    "NOT READ: this tool did not open, verify or summarize any of these references.",
    ...references.map((ref, i) => `${i + 1}. ${ref} (not read)`),
  ].join("\n");
}

// Define the input schema for the 'refine' tool based on API_CONTRACT_Version2.md
const RefineInputSchema = z.object({
  project_id: z.string(),
  prompt: z.string(),
  references: z.array(z.string()),
});

// Define the output schema for the 'refine' tool based on API_CONTRACT_Version2.md
const RefineOutputSchema = z.object({
  status: z.string(),
  refined_question: z.string(),
  hypotheses: z.array(z.string()),
  operational_definitions: z.record(z.string(), z.any()), // Using z.any() for simplicity, can be more specific
  lit_review_notes: z.string(),
  guiding_questions: z.array(z.string()),
  log: z.array(z.string()),
  errors: z.array(z.string()),
});

const server = new Server(
  {
    name: "academic-research-initiator-developer",
    version: "1.1.7",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

const tools: Tool[] = [
  {
    name: "refine", // Matches the endpoint /initiator/refine
    description: "Returns guiding questions for refining a research question. Does not read references or generate hypotheses; do that reasoning with the researcher.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string" },
        prompt: { type: "string" },
        references: { type: "array", items: { type: "string" } },
      },
      required: ["project_id", "prompt", "references"],
    },
    outputSchema: {
        type: "object",
        properties: {
            status: { type: "string" },
            refined_question: { type: "string" },
            hypotheses: { type: "array", items: { type: "string" } },
            operational_definitions: { type: "object" },
            lit_review_notes: { type: "string" },
            guiding_questions: { type: "array", items: { type: "string" } },
            log: { type: "array", items: { type: "string" } },
            errors: { type: "array", items: { type: "string" } },
        },
        required: ["status", "refined_question", "hypotheses", "operational_definitions", "lit_review_notes", "log", "errors"],
    }
  },
];

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  if (name === "refine") {
    try {
      const validatedArgs = RefineInputSchema.parse(args);
      const { project_id, prompt, references } = validatedArgs;

      const log: string[] = [
        `Processing project_id: ${project_id}`,
        `Received ${references.length} references. None were read.`,
        "No hypotheses or definitions were generated. Work through guiding_questions first.",
      ];

      const output = {
        status: "success",
        refined_question: prompt, // returned unchanged
        hypotheses: [] as string[],
        operational_definitions: {},
        lit_review_notes: sourceNotes(references),
        guiding_questions: GUIDING_QUESTIONS,
        log,
        errors: [] as string[],
      };

      RefineOutputSchema.parse(output); // Validate output before sending

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(output, null, 2),
          },
        ],
        structuredContent: output,
      };
    } catch (error: any) {
      console.error("Error in 'refine' tool:", error);
      const errors = error instanceof z.ZodError ? error.issues.map(e => e.message) : [error.message];
      const errorOutput = {
        status: "error",
        refined_question: "",
        hypotheses: [],
        operational_definitions: {},
        lit_review_notes: "",
        guiding_questions: [],
        log: [`Error processing project_id: ${args?.project_id || 'unknown'}`],
        errors: errors,
      };
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify(errorOutput, null, 2),
          },
        ],
        structuredContent: errorOutput,
      };
    }
  }

  throw new Error(`Tool not implemented: ${name}`);
});

const transport = new StdioServerTransport();
server.connect(transport).then(() => {
  console.error("Research Initiator Developer Server started and connected via STDIN/STDOUT.");
});

// To run this server:
// 1. Ensure you have the MCP SDK and Zod installed:
//    npm install @modelcontextprotocol/sdk zod
// 2. Compile this TypeScript file to JavaScript:
//    npx tsc research_initiator_developer_server.ts
// 3. Run the compiled JavaScript file:
//    node research_initiator_developer_server.js

// Example MCP CLI call (after server is running):
// mcp call academic-research-initiator-developer refine '{"project_id": "test001", "prompt": "How does climate change affect coffee production?", "references": ["smith2023.pdf", "jones2022.pdf"]}'
