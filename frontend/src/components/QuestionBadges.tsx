import { QUESTION_STATUS_LABELS, isUnresolved, type QuestionStatus } from "../api/questions";

/** E21: the status tag of a question; unresolved ones use the warning colour. */
export function QuestionStatusTag({ status }: { status: QuestionStatus }) {
  return <span className={isUnresolved(status) ? "tag tag--question" : "tag"}>{QUESTION_STATUS_LABELS[status]}</span>;
}

/** US-2103: shown when an unresolved question is past its due date. */
export function OverdueBadge() {
  return (
    <span className="tag tag--overdue" data-overdue="true">
      Overdue
    </span>
  );
}
