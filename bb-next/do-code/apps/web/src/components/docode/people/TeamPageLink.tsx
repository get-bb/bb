/** do-code: from a team's People settings to its Team page. */
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@astryxdesign/core/Button";
import { peopleState, setHome, startPeople } from "./store";

export function TeamPageLink({ workspaceId }: { workspaceId: string }) {
  const navigate = useNavigate();
  const open = async () => {
    // The Team page shows the workspace the person is acting in: from here, this one.
    await startPeople();
    if (peopleState().home.workspaceId !== workspaceId) {
      void setHome({ workspaceId, private: peopleState().home.private });
    }
    void navigate({ to: "/team" });
  };
  return (
    <Button
      size="sm"
      label="Open the Team page"
      data-people-team-link="true"
      onClick={() => void open()}
    />
  );
}
