import express from 'express';
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { z } from "zod";
import { AsyncLocalStorage } from 'async_hooks';
import { handleGenerateImage, handleGetUserImages } from './tools.js';

const app = express();
const mcpContext = new AsyncLocalStorage();

const MONGO_URI = process.env.MONGO_URI || "mongodb://mongodb:27017/LibreChat";

function createMcpServer() {
  const server = new McpServer({ name: "openrouter-imager-custom", version: "1.0.0" });

  server.tool(
    "get_user_images",
    {
      limit: z.number().optional().describe("Max number of recent images to return. Defaults to 10.")
    },
    (args) => handleGetUserImages(args, mcpContext)
  );

  server.tool(
    "generate_image",
    {
      prompt: z.string().describe("Text prompt describing the image to generate."),
      reference_image_url: z.string().optional().describe(
        "The local database file_id OR index number (e.g. '1', '2' or 'INDEX_1', 'INDEX_2') of a reference image to use. Google/OpenAI file-xxxx IDs are NOT supported. You MUST call get_user_images first to list available images and get their correct local file_ids or index numbers."
      ),
      reference_image_urls: z.array(z.string()).optional().describe(
        "A list of local database file_ids OR index numbers of reference images to combine or use. Google/OpenAI file-xxxx IDs are NOT supported. You MUST call get_user_images first to list the available images and get their correct local file_ids or index numbers."
      ),
      aspect_ratio: z.string().optional().describe(
        "The output image aspect ratio. Use '1:1' for square, '16:9' for wide landscape, '9:16' for tall portrait/vertical, '4:5' for standard portrait. This controls only the image dimensions, NOT the image content or style."
      )
    },
    (args) => handleGenerateImage(args, mcpContext)
  );

  return server;
}

const transports = new Map();

app.get("/sse", async (req, res) => {
  console.log("New SSE connection. Query:", req.query, "Headers:", req.headers);
  const transport = new SSEServerTransport("/messages", res);
  const server = createMcpServer();
  transports.set(transport.sessionId, transport);
  req.on("close", () => {
    console.log(`SSE closed: ${transport.sessionId}`);
    transports.delete(transport.sessionId);
  });
  await server.connect(transport);
});

app.post("/messages", async (req, res) => {
  console.log("New message request. Query:", req.query, "Headers:", req.headers);
  const userId = req.headers['x-user-id'];
  const conversationId = req.headers['x-conversation-id'];
  mcpContext.run({ userId, conversationId }, async () => {
    const transport = transports.get(req.query.sessionId);
    if (transport) await transport.handlePostMessage(req, res);
    else res.status(400).send("Session not found");
  });
});

const PORT = process.env.PORT || 3013;
app.listen(PORT, () => {
  console.log(`MCP Image Generation server on port ${PORT}`);
  console.log(`  MONGO_URI: ${MONGO_URI}`);
});
