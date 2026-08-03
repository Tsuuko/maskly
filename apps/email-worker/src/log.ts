// Structured JSON logging so messages stay searchable in Workers Logs.
export function logError(message: string, error: unknown): void {
  console.error(
    JSON.stringify({
      message,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
}
