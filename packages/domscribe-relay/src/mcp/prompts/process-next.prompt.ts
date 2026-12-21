import {
  McpPromptDefinition,
  McpPromptMessage,
  MCP_PROMPTS,
} from './prompt.defs.js';

const ProcessNextArgsSchema = {};

export class ProcessNextPrompt implements McpPromptDefinition<
  typeof ProcessNextArgsSchema
> {
  name = MCP_PROMPTS.PROCESS_NEXT;
  description =
    'Process the next queued UI annotation. Claims and processes one annotation from the queue.';
  argsSchema = ProcessNextArgsSchema;

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  promptCallback(_args: Record<string, string>): McpPromptMessage[] {
    return [
      {
        role: 'user',
        content: {
          type: 'text',
          text: `Process the next queued Domscribe annotation.

Use the domscribe.annotation.process tool to claim the next annotation.

If an annotation is found:
1. Read the userIntent and sourceLocation
2. Navigate to the source file and understand the context
3. Recommended for visual changes: before editing, call domscribe.verify.baseline with the element's dataDs as entryId
4. Implement the requested change
5. Use domscribe.annotation.respond to store your response
6. If you captured a baseline, call domscribe.verify.afterEdit with the baselineId and annotationId, and revisit the edit unless the verdict is match
7. Use domscribe.annotation.updateStatus to mark it as 'processed'

Verification is recommended, not required. If no browser is connected, skip it and complete the lifecycle.

If no annotation is found, inform the user that the queue is empty.`,
        },
      },
    ];
  }
}
