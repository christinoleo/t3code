import type { FactoryQuestion } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";

import { useConnectedEnvironmentIds } from "../../state/environments";

export function useOpenFactoryQuestion(question: FactoryQuestion | null) {
  const navigate = useNavigate();
  const connected = useConnectedEnvironmentIds();
  if (question === null) return null;
  const session = question.session;
  return () => {
    if (session !== undefined && connected.includes(session.environmentId)) {
      void navigate({ to: "/$environmentId/$threadId", params: session });
      return;
    }
    void navigate({
      to: "/workflows",
      search: { env: question.environmentId, run: question.runId },
    });
  };
}
