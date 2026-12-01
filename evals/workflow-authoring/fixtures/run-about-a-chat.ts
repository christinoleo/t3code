// Written the way an agent with only the skill would write it.
const { workflow, agent, subject } = T3;

export default [
  workflow(
    "chat-research",
    {
      version: 1,
      payload: Schema.Struct({ threadId: Schema.String, topic: Schema.String }),
      returns: Schema.String,
    },
    Effect.fn(function* (payload) {
      yield* subject({ threadId: payload.threadId });
      const research = yield* agent("research", {
        brief: `Research ${payload.topic}, and answer in plain text.`,
        project: "proj-1",
      });
      return research.value;
    }),
  ),
];
