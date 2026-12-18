// @md/drawings/api: the drawing framework's contract. A tool is one `ToolSpec` row (placement,
// capabilities, default style, and the hooks that project, pick and paint its drawings); one
// `ToolController` runs every tool from the chart's input and answers with commands and a preview;
// a `ToolContext` is what a tool reads of the frame; `Hit` and `Handle` say what is under the
// pointer.
export * from './context.ts';
export * from './controller.ts';
export * from './hit.ts';
export * from './spec.ts';
export * from './text.ts';
