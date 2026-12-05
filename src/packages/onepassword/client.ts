import { connect } from "node:net";
import { BrokerEnv, type BrokerReply, type BrokerRequest } from "./broker";

const args = process.argv.slice(2);
// Only template injection reads stdin; reading it elsewhere would consume a caller's pipe.
const readsStdin =
  args[0] === "inject" && !args.some((arg) => arg === "-i" || arg.startsWith("--in-file"));
const stdin: Buffer[] = [];
if (readsStdin) for await (const chunk of process.stdin) stdin.push(chunk as Buffer);

const request: BrokerRequest = {
  token: process.env[BrokerEnv.Token] ?? "",
  args,
  cwd: process.cwd(),
  env: Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  ),
  ...(readsStdin ? { stdin: Buffer.concat(stdin).toString("base64") } : {}),
};

const chunks: Buffer[] = [];
const socket = connect(process.env[BrokerEnv.Socket] ?? "", () =>
  socket.end(JSON.stringify(request)),
);
socket.on("data", (chunk: Buffer) => chunks.push(chunk));
socket.on("error", (error) => {
  process.stderr.write(`pi-env op broker: ${error.message}\n`);
  process.exitCode = 1;
});
socket.on("end", () => {
  const reply = JSON.parse(Buffer.concat(chunks).toString("utf8")) as BrokerReply;
  process.stdout.write(Buffer.from(reply.stdout, "base64"));
  process.stderr.write(Buffer.from(reply.stderr, "base64"));
  process.exitCode = reply.code;
});
