import { readFileSync } from "node:fs";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { transformSync } from "@babel/core";

export interface CompilerEvent {
  readonly kind: string;
  readonly fnName?: string | null;
  readonly detail?: { readonly reason?: string; readonly description?: string };
  readonly data?: unknown;
}

function transform(filePath: string, source: string): CompilerEvent[] {
  const events: CompilerEvent[] = [];
  transformSync(source, {
    filename: filePath,
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
    plugins: [
      [
        "babel-plugin-react-compiler",
        {
          panicThreshold: "none",
          logger: {
            logEvent: (_filename: unknown, event: CompilerEvent) => events.push(event),
          },
        },
      ],
    ],
  });
  return events;
}

/** The compiler's detail is a class with getters, which JSON would drop; project through the same accesses so a hit equals a fresh compile. */
export function recordCompilerEvents(events: readonly CompilerEvent[]): CompilerEvent[] {
  const recorded = events.map((event) => ({
    kind: event.kind,
    fnName: event.fnName,
    detail:
      event.detail === undefined
        ? undefined
        : { reason: event.detail?.reason, description: event.detail?.description },
    data:
      event.kind === "PipelineError" && event.data !== undefined ? String(event.data) : undefined,
  }));
  return JSON.parse(JSON.stringify(recorded)) as CompilerEvent[];
}

/**
 * Compiles on a worker thread, as the Vite build does: its 4 MB stack holds ChatView.tsx, which
 * overflows the test process's own on some Node versions.
 */
export function compileReactSource(filePath: string, source: string): Promise<CompilerEvent[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { compileReactSource: { filePath, source } },
    });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`React Compiler worker exited with ${code}.`)));
  });
}

export function compileReactModule(filePath: string): Promise<CompilerEvent[]> {
  return compileReactSource(filePath, readFileSync(filePath, "utf8"));
}

// Vitest's own workers load this module too, so only the marker above starts a compile.
if (!isMainThread && workerData?.compileReactSource) {
  const { filePath, source } = workerData.compileReactSource;
  parentPort!.postMessage(recordCompilerEvents(transform(filePath, source)));
}
