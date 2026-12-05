import { connect } from "node:net";
import { BrokerEnv, FrameReader, FrameType, type BrokerExit, type BrokerRequest } from "./protocol";

const args = process.argv.slice(2);
const socketPath = process.env[BrokerEnv.Socket] ?? "";
const env = Object.fromEntries(
  Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
);
const request: BrokerRequest = {
  token: process.env[BrokerEnv.Token] ?? "",
  args,
  cwd: process.cwd(),
  env,
};
// Only template injection reads stdin; forwarding it elsewhere would consume a caller's pipe.
const forwardsStdin =
  args[0] === "inject" && !args.some((arg) => arg === "-i" || arg.startsWith("--in-file"));

const socket = connect(socketPath);
const reader = new FrameReader();
let exited = false;

socket.on("connect", () => {
  socket.write(`${JSON.stringify(request)}\n`);
  if (forwardsStdin) process.stdin.pipe(socket);
  else socket.end();
});
socket.on("data", (chunk: Buffer) => {
  for (const frame of reader.push(chunk)) {
    if (frame.type === FrameType.Stdout) process.stdout.write(frame.payload);
    else if (frame.type === FrameType.Stderr) process.stderr.write(frame.payload);
    else if (frame.type === FrameType.Exit) {
      exited = true;
      process.exitCode = (JSON.parse(frame.payload.toString("utf8")) as BrokerExit).code;
    }
  }
});
socket.on("error", (error) => {
  process.stderr.write(`pi-env op broker: ${error.message}\n`);
  process.exitCode = 1;
});
socket.on("close", () => {
  if (!exited && process.exitCode === undefined) process.exitCode = 1;
  process.stdin.destroy();
});
