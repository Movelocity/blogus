import type { Space, SpaceVisibility } from "@blogus/shared";
import type { Command } from "commander";
import { apiRequest } from "../lib/http.js";

function parseVisibility(raw: string): SpaceVisibility {
  if (raw !== "public" && raw !== "private") {
    throw new Error("Visibility must be one of: public, private");
  }
  return raw;
}

export function registerSpaceCommands(program: Command) {
  const space = program.command("space").description("Manage document spaces");

  space
    .command("ls")
    .alias("list")
    .description("List accessible document spaces")
    .option("--json", "Output raw JSON")
    .action(async (options: { json?: boolean }) => {
      const result = await apiRequest<{ spaces: Space[] }>("/api/spaces");
      if (options.json) {
        console.log(JSON.stringify(result.spaces, null, 2));
        return;
      }
      for (const item of result.spaces) {
        const desc = item.description ? `\t${item.description}` : "";
        console.log(`/${item.slug}\t[${item.visibility}]\t${item.name}${desc}`);
      }
    });

  space
    .command("create")
    .description("Create a document space")
    .argument("<slug>", "Space URL/path slug (e.g. eng, blog)")
    .requiredOption("-n, --name <name>", "Display name")
    .option("-d, --description <description>", "Space description")
    .option("-v, --visibility <visibility>", "Space visibility: public or private (default: private)")
    .option("--icon <icon>", "Emoji or icon")
    .option("--json", "Output raw JSON")
    .action(
      async (
        slug: string,
        options: {
          name: string;
          description?: string;
          visibility?: string;
          icon?: string;
          json?: boolean;
        }
      ) => {
        const result = await apiRequest<{ space: Space }>("/api/spaces", {
          method: "POST",
          body: JSON.stringify({
            slug,
            name: options.name,
            description: options.description,
            visibility: options.visibility ? parseVisibility(options.visibility) : undefined,
            icon: options.icon
          })
        });
        if (options.json) {
          console.log(JSON.stringify(result.space, null, 2));
          return;
        }
        console.log(`Created /${result.space.slug} (${result.space.visibility})`);
      }
    );

  space
    .command("set")
    .description("Update space properties or visibility")
    .argument("<slug>", "Space slug")
    .option("-n, --name <name>", "New display name")
    .option("--slug <newSlug>", "New space slug")
    .option("-d, --description <description>", "New description")
    .option("-v, --visibility <visibility>", "Space visibility: public or private")
    .option("--icon <icon>", "Emoji or icon")
    .option("--json", "Output raw JSON")
    .action(
      async (
        slug: string,
        options: {
          name?: string;
          slug?: string;
          description?: string;
          visibility?: string;
          icon?: string;
          json?: boolean;
        }
      ) => {
        const current = await apiRequest<{ space: Space }>(`/api/spaces/${encodeURIComponent(slug)}`);
        const payload: Record<string, unknown> = {};
        if (options.name !== undefined) payload.name = options.name;
        if (options.slug !== undefined) payload.slug = options.slug;
        if (options.description !== undefined) payload.description = options.description;
        if (options.visibility !== undefined) payload.visibility = parseVisibility(options.visibility);
        if (options.icon !== undefined) payload.icon = options.icon;

        if (Object.keys(payload).length === 0) {
          throw new Error("Provide at least one option to update (--name, --slug, --description, --visibility, --icon)");
        }

        const result = await apiRequest<{ space: Space }>(`/api/spaces/${current.space.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload)
        });
        if (options.json) {
          console.log(JSON.stringify(result.space, null, 2));
          return;
        }
        console.log(`Updated /${result.space.slug} (${result.space.visibility})`);
      }
    );

  space
    .command("rm")
    .alias("delete")
    .description("Delete a space and all its contents")
    .argument("<slug>", "Space slug")
    .option("--json", "Output raw JSON")
    .action(async (slug: string, options: { json?: boolean }) => {
      const current = await apiRequest<{ space: Space }>(`/api/spaces/${encodeURIComponent(slug)}`);
      const result = await apiRequest<{ ok: boolean }>(`/api/spaces/${current.space.id}`, {
        method: "DELETE"
      });
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(`Deleted /${slug}`);
    });
}
