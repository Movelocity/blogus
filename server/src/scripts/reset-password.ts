import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { hashPassword } from "../auth/password.js";

const minPasswordLength = 8;
const maxPasswordLength = 256;
const defaultDatabaseUrl = "postgres://vault:vault_dev@localhost:5633/vault_page?sslmode=disable";

class PromptCancelledError extends Error {
  constructor() {
    super("cancelled");
    this.name = "PromptCancelledError";
  }
}

export interface ResetUser {
  id: string;
  email: string;
  name: string | null;
  role: string;
}

export function parseUserSelection(input: string, users: ResetUser[]): ResetUser | undefined {
  const value = input.trim();
  if (!value) {
    return undefined;
  }

  if (/^\d+$/.test(value)) {
    return users[Number(value) - 1];
  }

  const email = value.toLowerCase();
  return users.find((user) => user.email.toLowerCase() === email);
}

function createPrompter() {
  const stdin = process.stdin;
  const stdout = process.stdout;
  let rl: ReturnType<typeof createInterface> | undefined;

  function ensureRl() {
    if (!rl) {
      rl = createInterface({ input: stdin, output: stdout, terminal: stdin.isTTY });
      rl.on("SIGINT", () => {
        stdout.write("\n已取消，密码未修改。\n");
        process.exit(130);
      });
    }
    return rl;
  }

  function close() {
    rl?.close();
    rl = undefined;
  }

  function ask(question: string) {
    return new Promise<string>((resolve) => ensureRl().question(question, resolve));
  }

  function askHidden(question: string): Promise<string> {
    if (!stdin.isTTY) {
      return new Promise<string>((resolve) => {
        stdout.write(question);
        ensureRl().question("", (answer) => {
          stdout.write("\n");
          resolve(answer);
        });
      });
    }

    return new Promise<string>((resolve, reject) => {
      close();
      stdin.setRawMode(true);
      stdin.setEncoding("utf8");
      stdin.resume();
      stdout.write(question);

      let value = "";
      let escapeState = 0;

      const finish = () => {
        stdin.removeListener("data", onData);
        stdin.setRawMode(false);
        stdin.pause();
      };

      const onData = (chunk: string) => {
        for (const char of chunk) {
          const code = char.codePointAt(0) ?? 0;

          if (escapeState === 1) {
            escapeState = char === "[" || char === "O" ? 2 : 0;
            continue;
          }
          if (escapeState === 2) {
            if (code >= 0x40 && code <= 0x7e) {
              escapeState = 0;
            }
            continue;
          }
          if (char === "\u001b") {
            escapeState = 1;
            continue;
          }
          if (char === "\u0003" || char === "\u0004") {
            finish();
            stdout.write("\n已取消，密码未修改。\n");
            reject(new PromptCancelledError());
            return;
          }
          if (char === "\r" || char === "\n") {
            finish();
            stdout.write("\n");
            resolve(value);
            return;
          }
          if (char === "\u007f" || char === "\b") {
            if (value.length > 0) {
              value = value.slice(0, -1);
              stdout.write("\b \b");
            }
            continue;
          }
          if (code >= 0x20) {
            value += char;
            stdout.write("*");
          }
        }
      };

      stdin.on("data", onData);
    });
  }

  return {
    ask,
    askHidden,
    close
  };
}

type Prompter = ReturnType<typeof createPrompter>;

async function readNewPassword(prompter: Prompter): Promise<string> {
  console.log(`新密码要求：${minPasswordLength}-${maxPasswordLength} 个字符，输入过程显示为 *，按回车确认。`);

  for (;;) {
    const password = await prompter.askHidden("新密码: ");
    if (password.length < minPasswordLength || password.length > maxPasswordLength) {
      console.log(
        `密码长度不符合要求（已输入 ${password.length} 个字符，需要 ${minPasswordLength}-${maxPasswordLength} 个字符），请重新输入。`
      );
      continue;
    }
    // console.log(`已输入 ${password.length} 个字符。`);

    const confirmation = await prompter.askHidden("请再次输入确认: ");
    console.log(`已输入 ${confirmation.length} 个字符。`);
    if (confirmation !== password) {
      console.log("两次输入的密码不一致，请重新输入新密码。");
      continue;
    }

    return password;
  }
}

function printUsers(users: ResetUser[]) {
  console.log("步骤 1/2：选择要重置密码的账号");
  users.forEach((user, index) => {
    const name = user.name ? `（${user.name}）` : "";
    console.log(`  ${String(index + 1).padStart(2)}) ${user.email}${name}  [${user.role}]`);
  });
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL ?? defaultDatabaseUrl;
  const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  const prompter = createPrompter();

  try {
    const users = await sql<ResetUser[]>`
      SELECT id, email, name, role FROM users ORDER BY created_at ASC
    `;

    if (users.length === 0) {
      console.error("数据库里还没有任何账号，请先在网页注册首个管理员。");
      process.exitCode = 1;
      return;
    }

    printUsers(users);

    let user: ResetUser | undefined;
    const preselectedEmail = process.env.RESET_EMAIL?.trim();
    if (preselectedEmail) {
      user = parseUserSelection(preselectedEmail, users);
      if (!user) {
        console.error(`\n未找到账号：${preselectedEmail}`);
        process.exitCode = 1;
        return;
      }
      console.log(`\n已选择账号：${user.email}`);
    } else {
      const answer = await prompter.ask("\n输入账号序号或完整邮箱（直接回车取消）: ");
      user = parseUserSelection(answer, users);
      if (!user) {
        console.error("未选择有效账号，已退出。");
        process.exitCode = 1;
        return;
      }
      console.log(`\n已选择账号：${user.email}`);
    }

    console.log("\n步骤 2/2：设置新密码");
    const password = await readNewPassword(prompter);
    const passwordHash = await hashPassword(password);

    await sql`UPDATE users SET password_hash = ${passwordHash} WHERE id = ${user.id}`;
    const revokedSessions = await sql<{ id: string }[]>`
      DELETE FROM auth_sessions WHERE user_id = ${user.id} RETURNING id
    `;

    console.log(`\n已重置 ${user.email} 的密码，并注销 ${revokedSessions.length} 个登录会话。`);
    console.log("现在可以用新密码在网页登录。");
  } finally {
    prompter.close();
    await sql.end();
  }
}

const entryPoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : undefined;
if (entryPoint && import.meta.url === entryPoint) {
  main().catch((cause) => {
    if (cause instanceof PromptCancelledError) {
      process.exitCode = 130;
      return;
    }
    console.error(cause instanceof Error ? cause.message : cause);
    process.exitCode = 1;
  });
}