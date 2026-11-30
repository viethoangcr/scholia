#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig, ScholiaClient } from "./api.js";
import { createScholiaServer } from "./server.js";

const server = createScholiaServer(new ScholiaClient(loadConfig()));
await server.connect(new StdioServerTransport());
