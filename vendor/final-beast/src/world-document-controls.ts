import type { WorldId } from "./contracts";
import { Effect } from "effect";
import { WORLD_DOCUMENT_VERSION, WorldRejected } from "./world-document";
import type { WorldReader } from "./world-execution";

type Action = () => Effect.Effect<void, WorldRejected>;

/** Browser storage is an adapter, never a second state owner. */
export function worldDocumentControls(options: {
  readonly title: string;
  readonly world: WorldId;
  readonly execution: WorldReader;
  readonly restore: (text: string) => WorldRejected | undefined;
  readonly run: (action: Action) => void;
}) {
  const { title, world, execution, run } = options;
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = `${title} document`;
  const text = document.createElement("textarea");
  text.setAttribute("aria-label", `${title} JSON`);
  const storageKey = `final-beast:world:${world}:v${WORLD_DOCUMENT_VERSION}`;
  const storage = (action: () => void) =>
    Effect.try({
      try: action,
      catch: () => new WorldRejected({ world, reason: "document", detail: "storage" }),
    });
  const button = (label: string, action: Action) => {
    const node = document.createElement("button");
    node.type = "button";
    node.textContent = label;
    node.addEventListener("click", () => run(action));
    return node;
  };
  const exportJson = () => {
    const json = execution.export(world);
    if (json instanceof WorldRejected) throw json;
    text.value = json;
    return json;
  };
  const restore = () =>
    Effect.suspend(() => {
      const failure = options.restore(text.value);
      return failure ? Effect.fail(failure) : Effect.void;
    });
  details.append(
    summary,
    text,
    button(`Export ${title} JSON`, () =>
      storage(() => {
        exportJson();
      }),
    ),
    button(`Import ${title} JSON`, restore),
    button(`Save ${title} locally`, () =>
      storage(() => localStorage.setItem(storageKey, exportJson())),
    ),
    button(`Restore local ${title}`, () =>
      storage(() => {
        text.value = localStorage.getItem(storageKey) ?? "";
      }).pipe(Effect.andThen(restore)),
    ),
  );
  return { details, button };
}
