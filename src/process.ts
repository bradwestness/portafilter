const decode = new TextDecoder();
const encode = new TextEncoder();

export interface ProcessResult {
  success: boolean;
  stdout: string;
  stderr: string;
}

/** Run a fixed executable with bounded wall time and optional standard input. */
export async function run(
  executable: string,
  args: string[],
  input?: string,
): Promise<ProcessResult> {
  const child = new Deno.Command(executable, {
    args,
    stdin: input === undefined ? "null" : "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const timeout = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
  }, 15_000);
  try {
    const output = child.output();
    const send = input === undefined
      ? undefined
      : new Blob([encode.encode(input)]).stream().pipeTo(child.stdin);
    const [result] = await Promise.all([output, send]);
    return {
      success: result.success,
      stdout: decode.decode(result.stdout),
      stderr: decode.decode(result.stderr),
    };
  } finally {
    clearTimeout(timeout);
  }
}
