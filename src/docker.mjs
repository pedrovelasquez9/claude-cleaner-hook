// Opt-in docker cleanup: stopped non-compose containers, unused images, build cache. Never volumes.
import { spawnSync } from "node:child_process";
import { isWindows, runLogged } from "./platform.mjs";

// Docker Desktop first; on Windows, docker inside WSL as a fallback.
function dockerCommand() {
  if (spawnSync("docker", ["version"], { shell: isWindows, stdio: "ignore" }).status === 0) return ["docker"];
  if (isWindows && spawnSync("wsl.exe", ["-e", "docker", "version"], { stdio: "ignore" }).status === 0) return ["wsl.exe", "-e", "docker"];
  return null;
}

export function cleanDocker({ config, dryRun }) {
  if (!config.docker) return console.log("docker: off (set \"docker\": true to enable)\n");
  if (dryRun) return console.log("docker: skipped in a dry run\n");
  const docker = dockerCommand();
  if (!docker) return console.log("docker: not reachable, skipped\n");
  const [command, ...prefix] = docker;
  runLogged(command, [...prefix, "container", "prune", "-f", "--filter", "label!=com.docker.compose.project"]);
  runLogged(command, [...prefix, "image", "prune", "-a", "-f"]);
  runLogged(command, [...prefix, "builder", "prune", "-a", "-f"]);
}
