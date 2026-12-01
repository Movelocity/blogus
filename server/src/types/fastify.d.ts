import type { CurrentUser } from "@blogus/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../db/schema.js";
import type { StoredFile, PutFileInput, GetFileResult } from "../plugins/storage.js";

declare module "fastify" {
  interface FastifyInstance {
    db: PostgresJsDatabase<typeof schema>;
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    optionalAuthenticate: (request: FastifyRequest) => Promise<void>;
    storage: {
      putFile(input: PutFileInput): Promise<StoredFile>;
      getFileStream(key: string): Promise<GetFileResult | null>;
      deleteFile(key: string): Promise<void>;
      check(): Promise<{ ok: true; driver: "local" } | { ok: boolean; driver: "minio"; bucket: string }>;
    };
  }

  interface FastifyRequest {
    authSessionId?: string;
    currentUser?: CurrentUser;
  }
}
