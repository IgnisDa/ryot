#!/usr/bin/env bun
import { run } from "./run";

run(process.execPath, "lint", "--fix", ".");
run(process.execPath, "fmt", ".", "--write");
