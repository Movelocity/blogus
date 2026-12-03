import type { Command } from "commander";
import {
  listRemoteProfiles,
  removeRemoteProfile,
  upsertRemoteProfile,
  useRemoteProfile
} from "../lib/config.js";

async function printRemotes(options: { json?: boolean }) {
  const result = await listRemoteProfiles();
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  for (const item of result.remotes) {
    const marker = item.active ? "*" : " ";
    const authTag = item.authenticated ? "[logged in]" : "[no token]";
    const webPart = item.webBaseUrl ? ` (web: ${item.webBaseUrl})` : "";
    console.log(`${marker} ${item.name.padEnd(8)} ${item.apiBaseUrl}${webPart}\t${authTag}`);
  }
  if (result.overrideSelector) {
    console.log(`(runtime override active: ${result.overrideSelector})`);
  }
}

export function registerRemoteCommands(program: Command) {
  const remote = program
    .command("remote")
    .description("Inspect or switch Blogus server remotes (each remote keeps its own login token)")
    .option("--json", "Output raw JSON")
    .action(async (options: { json?: boolean }) => {
      await printRemotes(options);
    });

  remote
    .command("ls")
    .description("List configured remotes and login status")
    .option("--json", "Output raw JSON")
    .action(async (options: { json?: boolean }) => {
      await printRemotes(options);
    });

  remote
    .command("use")
    .description("Switch default active remote (e.g. local, prod, or an http(s):// URL)")
    .argument("<target>", "Remote name (e.g. local, prod) or full API URL")
    .option("--json", "Output raw JSON")
    .action(async (target: string, options: { json?: boolean }) => {
      const { name, profile } = await useRemoteProfile(target);
      if (options.json) {
        console.log(
          JSON.stringify(
            {
              currentRemote: name,
              apiBaseUrl: profile.apiBaseUrl,
              webBaseUrl: profile.webBaseUrl,
              authenticated: Boolean(profile.token)
            },
            null,
            2
          )
        );
        return;
      }
      const authNote = profile.token ? "logged in" : 'not logged in — run "blogus-cli login" if needed';
      console.log(`Switched to remote "${name}" (${profile.apiBaseUrl}) [${authNote}]`);
    });

  remote
    .command("set")
    .alias("add")
    .description("Add or update a named remote")
    .argument("<name>", "Short alias (e.g. local, prod, staging)")
    .argument("<apiBaseUrl>", "API base URL (e.g. http://127.0.0.1:3009 or https://hollway.top)")
    .option("-w, --web <webBaseUrl>", "Optional frontend URL for browser login")
    .action(async (name: string, apiBaseUrl: string, options: { web?: string }) => {
      const saved = await upsertRemoteProfile(name, apiBaseUrl, options.web);
      console.log(`Saved remote "${name}" -> ${saved.apiBaseUrl}`);
    });

  remote
    .command("rm")
    .description("Remove a saved non-active remote")
    .argument("<name>", "Remote alias")
    .action(async (name: string) => {
      await removeRemoteProfile(name);
      console.log(`Removed remote "${name}"`);
    });
}
