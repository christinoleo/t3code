import type { IssueDetail } from "@t3tools/contracts";

import type { Actor } from "./taskModel.ts";

export interface IssueSource {
  readonly environmentId: string;
  readonly threadId: string;
}

const SOURCE_LINE = /^<!-- t3-source: ([^/\s]+)\/([^/\s]+) -->$/m;

export const withSourceLine = (body: string, source: IssueSource) => {
  const line = `<!-- t3-source: ${encodeURIComponent(source.environmentId)}/${encodeURIComponent(source.threadId)} -->`;
  const marked = body === "" ? line : `${body}\n\n${line}`;
  // GitHub refuses a body over this, so a full one goes without the line.
  return marked.length > 65_536 ? body : marked;
};

type IssueRead = Pick<IssueDetail, "body" | "author" | "viewer" | "url">;

const openedByTheAccountThisServerFilesWith = (detail: IssueRead) =>
  detail.viewer !== null && detail.author?.login === detail.viewer;

export const authorOfIssue = (detail: IssueRead): Actor => {
  const tracker: Actor = { kind: "tracker", url: detail.url };
  const found = SOURCE_LINE.exec(detail.body);
  if (found === null || !openedByTheAccountThisServerFilesWith(detail)) return tracker;
  try {
    return {
      kind: "agent",
      environmentId: decodeURIComponent(found[1]!),
      threadId: decodeURIComponent(found[2]!),
    };
  } catch {
    return tracker;
  }
};
