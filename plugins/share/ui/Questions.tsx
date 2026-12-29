import { Navigate } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import type { ThreadRowMetadataProps } from "@get-bb/plugin/experimental-ui";
import { useAsks, useMe, useQuestions, type Question } from "../people";

/** Under a thread's title: whose answer its agent waits for. */
export function Asks({
  thread,
  data,
}: ThreadRowMetadataProps<ReadonlyMap<string, string>>) {
  const who = data.get(thread.id);
  return who === undefined || !thread.hasPendingInteraction ? null : (
    <span>Asks {who}</span>
  );
}

export function QuestionList({ onOpen }: { onOpen(): void }) {
  const navigate = useService(Navigate);
  const me = useMe()?.person?.id;
  const questions = useQuestions();
  const asks = useAsks();
  const yours = questions.filter(({ personId }) => personId === me);
  const others = questions.filter(({ personId }) => personId !== me);
  const rows = (shown: readonly Question[]) =>
    shown.map((question) => (
      <li key={question.id}>
        <button
          type="button"
          className="flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-state-hover"
          onClick={() => {
            navigate.toThread(question.threadId);
            onOpen();
          }}
        >
          <span className="min-w-0 flex-1 truncate">
            {question.threadTitle}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">
            Asks {asks.get(question.threadId)}
          </span>
        </button>
      </li>
    ));
  return questions.length === 0 ? (
    <p className="text-sm text-muted-foreground">
      No agent waits for an answer.
    </p>
  ) : (
    <ul className="-mx-2">{rows([...yours, ...others])}</ul>
  );
}
