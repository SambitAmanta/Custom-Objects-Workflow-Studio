import React from "react";
import { WorkflowActions } from "../components/WorkflowActions";
import { WorkflowTransition } from "../types";

export default {
  title: "Components/WorkflowActions",
  component: WorkflowActions,
};

const draftTransitions: WorkflowTransition[] = [
  {
    name: "submit",
    from_state: "draft",
    to_state: "submitted",
    roles: ["admin", "editor"],
  },
];

const submittedTransitions: WorkflowTransition[] = [
  {
    name: "approve",
    from_state: "submitted",
    to_state: "approved",
    roles: ["admin"],
    has_conditions: true,
  },
  {
    name: "reject",
    from_state: "submitted",
    to_state: "rejected",
    roles: ["admin"],
  },
];

export const DraftState = () => (
  <div className="max-w-xl p-8">
    <h3 className="mb-4 text-lg font-bold text-slate-900">Draft State (Submit Action Available)</h3>
    <WorkflowActions
      currentState="draft"
      availableTransitions={draftTransitions}
      onTransition={(name) => alert(`Triggering transition: ${name}`)}
    />
  </div>
);

export const SubmittedState = () => (
  <div className="max-w-xl p-8">
    <h3 className="mb-4 text-lg font-bold text-slate-900">
      Submitted State (Approve with Guard Condition / Reject Actions)
    </h3>
    <WorkflowActions
      currentState="submitted"
      availableTransitions={submittedTransitions}
      onTransition={(name) => alert(`Triggering transition: ${name}`)}
    />
  </div>
);

export const ApprovedTerminalState = () => (
  <div className="max-w-xl p-8">
    <h3 className="mb-4 text-lg font-bold text-slate-900">
      Approved State (Terminal or No Available Actions)
    </h3>
    <WorkflowActions
      currentState="approved"
      availableTransitions={[]}
      onTransition={(name) => alert(`Triggering transition: ${name}`)}
    />
  </div>
);

