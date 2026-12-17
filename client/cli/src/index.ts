#!/usr/bin/env node
import { Command } from "commander";
import { registerAssetCommands } from "./commands/asset.js";
import { registerAuthCommands } from "./commands/auth.js";
import { registerFsCommands } from "./commands/fs.js";
import { registerPublishCommands } from "./commands/publish.js";
import { registerRemoteCommands } from "./commands/remote.js";
import { registerSpaceCommands } from "./commands/space.js";
import { registerUploadCommands } from "./commands/upload.js";
import { setRuntimeRemoteOverride } from "./lib/config.js";
import { SessionExpiredError } from "./lib/http.js";

const program = new Command();

program
  .name("blogus-cli")
  .description("Command line interface for Blogus")
  .version("0.3.0")
  .option("-R, --remote <target>", "Temporarily target a named remote (e.g. local, prod) or API URL for this command")
  .hook("preAction", (thisCommand) => {
    const opts = thisCommand.optsWithGlobals<{ remote?: string }>();
    setRuntimeRemoteOverride(opts.remote);
  });

registerRemoteCommands(program);
registerAuthCommands(program);
registerSpaceCommands(program);
registerFsCommands(program);
registerAssetCommands(program);
registerPublishCommands(program);
registerUploadCommands(program);

try {
  await program.parseAsync();
} catch (err) {
  if (err instanceof SessionExpiredError) {
    console.error("Session expired. Please log in again: blogus-cli login");
  } else if (err instanceof TypeError && err.message.includes("fetch")) {
    console.error("Cannot connect to server. Is it running?");
  } else if (err instanceof Error) {
    console.error(`Error: ${err.message}`);
  } else {
    console.error("An unexpected error occurred.");
  }
  process.exit(1);
}
